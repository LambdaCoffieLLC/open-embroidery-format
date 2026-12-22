// SPDX-License-Identifier: Apache-2.0
//! `inflate.ts`: a raw DEFLATE decompressor (RFC 1951).
//!
//! The output is bounded, truncated input is always an error, and malformed
//! code-length sequences are refused. As in the TypeScript, a Huffman code
//! that is over-subscribed or incomplete is not refused when its table is
//! built: an unassigned code is an error only when the data uses it.

use alloc::format;
use alloc::vec;
use alloc::vec::Vec;

use crate::errors::{OefError, Result};
use crate::json::number_to_string;

struct HuffmanTable {
    /// Indexed by the next `max_bits` input bits; `symbol | (length << 16)`, or -1.
    symbols: Vec<i32>,
    max_bits: u32,
}

/// Code lengths are at most 15: they come from 3-bit fields and from the
/// code length alphabet's symbols 0 to 15.
fn build_huffman_table(lengths: &[u8]) -> HuffmanTable {
    let max_bits = usize::from(lengths.iter().copied().max().unwrap_or(0)).min(15);
    if max_bits == 0 {
        return HuffmanTable { symbols: vec![-1], max_bits: 0 };
    }
    let mut counts = [0u16; 16];
    for &len in lengths {
        if len != 0 {
            counts[usize::from(len) & 15] += 1;
        }
    }
    let mut next = [0u16; 16];
    let mut code: u32 = 0;
    for bits in 1..=max_bits {
        code = (code + u32::from(counts[bits - 1])) << 1;
        next[bits] = code as u16;
    }
    let size = 1usize << max_bits;
    let mut symbols = vec![-1i32; size];
    for (sym, &len) in lengths.iter().enumerate() {
        let len = usize::from(len) & 15;
        if len == 0 {
            continue;
        }
        let c = usize::from(next[len]);
        next[len] = next[len].wrapping_add(1);
        let mut reversed = 0usize;
        for b in 0..len {
            reversed |= ((c >> b) & 1) << (len - 1 - b);
        }
        let mut idx = reversed;
        while idx < size {
            symbols[idx] = (sym | (len << 16)) as i32;
            idx += 1 << len;
        }
    }
    HuffmanTable { symbols, max_bits: max_bits as u32 }
}

fn fixed_tables() -> (HuffmanTable, HuffmanTable) {
    let mut lit = [0u8; 288];
    for (i, len) in lit.iter_mut().enumerate() {
        *len = match i {
            0..=143 => 8,
            144..=255 => 9,
            256..=279 => 7,
            _ => 8,
        };
    }
    (build_huffman_table(&lit), build_huffman_table(&[5u8; 30]))
}

const LENGTH_BASE: [u16; 29] = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LENGTH_EXTRA: [u8; 29] = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DIST_BASE: [u16; 30] = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
const DIST_EXTRA: [u8; 30] = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
const CL_ORDER: [usize; 19] = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

fn truncated() -> OefError {
    OefError::error("Inflate: unexpected end of data")
}

struct BitReader<'a> {
    data: &'a [u8],
    pos: usize,
    /// At most 22 bits are ever buffered.
    bit_buf: u32,
    bit_count: u32,
}

impl<'a> BitReader<'a> {
    fn read_bits(&mut self, n: u32) -> Result<u32> {
        if n == 0 {
            return Ok(0);
        }
        while self.bit_count < n {
            let byte = *self.data.get(self.pos).ok_or_else(truncated)?;
            self.pos += 1;
            self.bit_buf |= u32::from(byte) << self.bit_count;
            self.bit_count += 8;
        }
        let value = self.bit_buf & ((1 << n) - 1);
        self.bit_buf >>= n;
        self.bit_count -= n;
        Ok(value)
    }

    fn decode_symbol(&mut self, table: &HuffmanTable) -> Result<usize> {
        // Fill up to max_bits, tolerating the end of input: the code may be shorter.
        while self.bit_count < table.max_bits {
            match self.data.get(self.pos) {
                Some(&byte) => {
                    self.pos += 1;
                    self.bit_buf |= u32::from(byte) << self.bit_count;
                    self.bit_count += 8;
                }
                None => break,
            }
        }
        let index = (self.bit_buf & ((1u32 << table.max_bits) - 1)) as usize;
        let entry = match table.symbols.get(index) {
            Some(&entry) if entry != -1 => entry as u32,
            _ => return Err(OefError::error("Inflate: invalid Huffman code")),
        };
        let len = entry >> 16;
        if len > self.bit_count {
            return Err(truncated());
        }
        self.bit_buf >>= len;
        self.bit_count -= len;
        Ok((entry & 0xffff) as usize)
    }

    /// Drop the partial byte and hand any whole buffered bytes back to the byte stream.
    fn align_to_byte(&mut self) {
        let drop = self.bit_count & 7;
        self.bit_count -= drop;
        self.pos -= (self.bit_count >> 3) as usize;
        self.bit_buf = 0;
        self.bit_count = 0;
    }

    fn read_u16(&mut self) -> Result<usize> {
        match (self.data.get(self.pos), self.data.get(self.pos + 1)) {
            (Some(&lo), Some(&hi)) => {
                self.pos += 2;
                Ok(usize::from(lo) | (usize::from(hi) << 8))
            }
            _ => Err(truncated()),
        }
    }
}

struct Output {
    buf: Vec<u8>,
    max: f64,
}

impl Output {
    fn ensure(&mut self, extra: usize) -> Result<()> {
        let required = self.buf.len() as f64 + extra as f64;
        if required > self.max {
            return Err(OefError::error(format!("Inflate: output exceeds the limit of {} bytes", number_to_string(self.max))));
        }
        // Out of memory is an error, as it is where the TypeScript's buffer cannot grow (V8's words for it).
        self.buf.try_reserve(extra).map_err(|_| OefError::range("Array buffer allocation failed"))
    }

    fn copy_back(&mut self, distance: usize, length: usize) -> Result<()> {
        if distance > self.buf.len() {
            return Err(OefError::error("Inflate: back-reference before the start of the output"));
        }
        self.ensure(length)?;
        let src = self.buf.len() - distance;
        if distance >= length {
            self.buf.extend_from_within(src..src + length);
        } else {
            // The copy overlaps what it writes: the bytes repeat.
            for i in 0..length {
                let byte = self.buf[src + i];
                self.buf.push(byte);
            }
        }
        Ok(())
    }
}

/// Decompress raw DEFLATE data. An `Error` when the output would exceed
/// `max_output_length` bytes (`f64::INFINITY` for no limit, the TypeScript's
/// default), and on any malformed or truncated input. `size_hint` (the
/// declared uncompressed size; the TypeScript's default is four times the
/// input) sizes the first buffer, but never beyond what the input could
/// plausibly hold.
///
/// A `max_output_length` of NaN makes the TypeScript loop for ever; here it
/// is no limit.
pub fn inflate_raw(data: &[u8], max_output_length: f64, size_hint: usize) -> Result<Vec<u8>> {
    let mut bits = BitReader { data, pos: 0, bit_buf: 0, bit_count: 0 };
    // A declared size is not trusted with memory: start no larger than a
    // generous ratio of the input and grow as the data really arrives.
    let capacity = size_hint.min(data.len().saturating_mul(8).max(1 << 16));
    let capacity = if max_output_length >= 0.0 && (capacity as f64) > max_output_length { max_output_length as usize } else { capacity };
    let mut out = Output { buf: Vec::new(), max: max_output_length };
    // The first buffer is a convenience: without it the output grows as it comes.
    let _ = out.buf.try_reserve(capacity);
    let mut fixed: Option<(HuffmanTable, HuffmanTable)> = None;
    let mut last = false;
    while !last {
        last = bits.read_bits(1)? == 1;
        match bits.read_bits(2)? {
            0 => {
                bits.align_to_byte();
                let len = bits.read_u16()?;
                let nlen = bits.read_u16()?;
                if (len ^ nlen) != 0xffff {
                    return Err(OefError::error("Inflate: invalid stored block length"));
                }
                let block = data.get(bits.pos..bits.pos + len).ok_or_else(truncated)?;
                out.ensure(len)?;
                out.buf.extend_from_slice(block);
                bits.pos += len;
            }
            1 => {
                let (lit, dist) = fixed.get_or_insert_with(fixed_tables);
                inflate_block(&mut bits, &mut out, lit, dist)?;
            }
            2 => {
                let (lit, dist) = read_dynamic_tables(&mut bits)?;
                inflate_block(&mut bits, &mut out, &lit, &dist)?;
            }
            _ => return Err(OefError::error("Inflate: invalid block type 3")),
        }
    }
    Ok(out.buf)
}

fn inflate_block(bits: &mut BitReader<'_>, out: &mut Output, lit: &HuffmanTable, dist: &HuffmanTable) -> Result<()> {
    loop {
        let sym = bits.decode_symbol(lit)?;
        if sym < 256 {
            out.ensure(1)?;
            out.buf.push(sym as u8);
        } else if sym == 256 {
            return Ok(());
        } else {
            let li = sym - 257;
            let (base, extra) = match (LENGTH_BASE.get(li), LENGTH_EXTRA.get(li)) {
                (Some(&base), Some(&extra)) => (base, extra),
                _ => return Err(OefError::error(format!("Inflate: invalid length code {}", sym))),
            };
            let length = usize::from(base) + bits.read_bits(u32::from(extra))? as usize;
            let di = bits.decode_symbol(dist)?;
            let (base, extra) = match (DIST_BASE.get(di), DIST_EXTRA.get(di)) {
                (Some(&base), Some(&extra)) => (base, extra),
                _ => return Err(OefError::error(format!("Inflate: invalid distance code {}", di))),
            };
            let distance = usize::from(base) + bits.read_bits(u32::from(extra))? as usize;
            out.copy_back(distance, length)?;
        }
    }
}

fn read_dynamic_tables(bits: &mut BitReader<'_>) -> Result<(HuffmanTable, HuffmanTable)> {
    let hlit = bits.read_bits(5)? as usize + 257;
    let hdist = bits.read_bits(5)? as usize + 1;
    let hclen = bits.read_bits(4)? as usize + 4;
    if hlit > 286 || hdist > 30 {
        return Err(OefError::error("Inflate: too many length or distance codes"));
    }

    let mut cl_lengths = [0u8; 19];
    for &slot in CL_ORDER.iter().take(hclen) {
        cl_lengths[slot] = bits.read_bits(3)? as u8;
    }
    let cl_table = build_huffman_table(&cl_lengths);

    let total = hlit + hdist;
    let mut lengths = vec![0u8; total];
    let mut i = 0;
    while i < total {
        let sym = bits.decode_symbol(&cl_table)?;
        let (value, repeat) = if sym < 16 {
            lengths[i] = sym as u8;
            i += 1;
            continue;
        } else if sym == 16 {
            if i == 0 {
                return Err(OefError::error("Inflate: code length repeat with no previous length"));
            }
            (lengths[i - 1], 3 + bits.read_bits(2)? as usize)
        } else if sym == 17 {
            (0, 3 + bits.read_bits(3)? as usize)
        } else {
            (0, 11 + bits.read_bits(7)? as usize)
        };
        if i + repeat > total {
            return Err(OefError::error("Inflate: code lengths overflow"));
        }
        lengths[i..i + repeat].fill(value);
        i += repeat;
    }
    if lengths[256] == 0 {
        return Err(OefError::error("Inflate: no end-of-block code"));
    }
    Ok((build_huffman_table(&lengths[..hlit]), build_huffman_table(&lengths[hlit..])))
}
