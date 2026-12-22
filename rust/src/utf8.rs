// SPDX-License-Identifier: Apache-2.0
//! `utf8.ts`: UTF-8 encode and decode.

use alloc::format;
use alloc::string::String;
use alloc::vec::Vec;

use crate::errors::{OefError, Result};

/// Encode a string as UTF-8. (The TypeScript turns a lone surrogate into
/// U+FFFD; a Rust string has none.)
pub fn utf8_encode(text: &str) -> Vec<u8> {
    text.as_bytes().to_vec()
}

/// Decode UTF-8. When `strict` (the TypeScript's default), malformed input is
/// an `Error` naming the byte the bad sequence starts at; otherwise every byte
/// that does not start a well-formed sequence becomes one U+FFFD.
pub fn utf8_decode(bytes: &[u8], strict: bool) -> Result<String> {
    // Well-formed input, which is nearly all of it, is decoded in one pass.
    if let Ok(text) = core::str::from_utf8(bytes) {
        return Ok(String::from(text));
    }
    let mut out = String::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        let b0 = bytes[i];
        if b0 < 0x80 {
            out.push(b0 as char);
            i += 1;
            continue;
        }
        let (need, mut cp): (usize, u32) = if (0xc2..=0xdf).contains(&b0) {
            (1, u32::from(b0 & 0x1f))
        } else if (0xe0..=0xef).contains(&b0) {
            (2, u32::from(b0 & 0x0f))
        } else if (0xf0..=0xf4).contains(&b0) {
            (3, u32::from(b0 & 0x07))
        } else {
            (0, 0)
        };
        let mut ok = need > 0;
        let mut k = 1;
        while ok && k <= need {
            match bytes.get(i + k) {
                Some(&b) if b & 0xc0 == 0x80 => cp = (cp << 6) | u32::from(b & 0x3f),
                _ => ok = false,
            }
            k += 1;
        }
        if ok {
            let min = if need == 1 {
                0x80
            } else if need == 2 {
                0x800
            } else {
                0x10000
            };
            if cp < min || cp > 0x10ffff || (0xd800..=0xdfff).contains(&cp) {
                ok = false;
            }
        }
        match char::from_u32(cp) {
            Some(c) if ok => {
                out.push(c);
                i += need + 1;
            }
            _ => {
                if strict {
                    return Err(OefError::error(format!("Malformed UTF-8 at byte {}", i)));
                }
                out.push('\u{fffd}');
                i += 1;
            }
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strict_names_the_first_bad_byte() {
        assert_eq!(utf8_decode(b"ab\xc3\xa9", true).unwrap(), "ab\u{e9}");
        assert_eq!(utf8_decode(b"ab\xc3", true).unwrap_err().message, "Malformed UTF-8 at byte 2");
        assert_eq!(utf8_decode(b"\xed\xa0\x80", true).unwrap_err().message, "Malformed UTF-8 at byte 0");
        assert_eq!(utf8_decode(b"a\xe2\x82z\xc0\x80", false).unwrap(), "a\u{fffd}\u{fffd}z\u{fffd}\u{fffd}");
    }
}
