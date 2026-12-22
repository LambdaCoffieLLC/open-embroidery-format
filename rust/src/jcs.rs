// SPDX-License-Identifier: Apache-2.0
//! `jcs.ts`: the JSON Canonicalization Scheme (RFC 8785).
//!
//! Strings and numbers as `JSON.stringify` writes them (`json.rs`), object
//! members sorted by their UTF-16 code units.

use alloc::format;
use alloc::string::String;
use alloc::vec::Vec;

use crate::errors::{OefError, Result};
use crate::json::{cmp_utf16, write_number, write_quoted, Json};

/// The canonical JSON text of `value`. An `Error` on a non-finite number,
/// naming where it is (`$.a[0].b`).
pub fn canonical_json(value: &Json) -> Result<String> {
    let mut out = String::new();
    // Where a value is matters only to the error: it is tracked only when there is one to give.
    let mut path = if value.has_non_finite() { Some(String::from("$")) } else { None };
    serialise(value, &mut path, &mut out)?;
    Ok(out)
}

fn serialise(value: &Json, path: &mut Option<String>, out: &mut String) -> Result<()> {
    match value {
        Json::Null => out.push_str("null"),
        Json::Bool(b) => out.push_str(if *b { "true" } else { "false" }),
        Json::Str(s) => write_quoted(s, out),
        Json::Num(n) => {
            if !n.is_finite() {
                return Err(OefError::error(format!("canonicalJson: non-finite number at {}", path.as_deref().unwrap_or("$"))));
            }
            write_number(*n, out);
        }
        Json::Arr(items) => {
            out.push('[');
            let base = path.as_ref().map_or(0, String::len);
            for (i, item) in items.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                if let Some(path) = path {
                    path.push_str(&format!("[{}]", i));
                }
                serialise(item, path, out)?;
                if let Some(path) = path {
                    path.truncate(base);
                }
            }
            out.push(']');
        }
        Json::Obj(entries) => {
            let mut sorted: Vec<&(String, Json)> = entries.iter().collect();
            sorted.sort_by(|a, b| cmp_utf16(&a.0, &b.0));
            out.push('{');
            let base = path.as_ref().map_or(0, String::len);
            for (i, (key, member)) in sorted.into_iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                write_quoted(key, out);
                out.push(':');
                if let Some(path) = path {
                    path.push('.');
                    path.push_str(key);
                }
                serialise(member, path, out)?;
                if let Some(path) = path {
                    path.truncate(base);
                }
            }
            out.push('}');
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::json::parse;

    #[test]
    fn sorts_members_by_utf16_units() {
        let v = parse("{\"b\":1,\"a\":[2,{\"z\":null,\"y\":1e21}],\"\u{1f600}\":1,\"\u{ff5e}\":2,\"10\":0,\"9\":0}").unwrap();
        assert_eq!(canonical_json(&v).unwrap(), "{\"10\":0,\"9\":0,\"a\":[2,{\"y\":1e+21,\"z\":null}],\"b\":1,\"\u{1f600}\":1,\"\u{ff5e}\":2}");
        let bad = parse("{\"a\":[1,{\"b c\":1e999}]}").unwrap();
        assert_eq!(canonical_json(&bad).unwrap_err().message, "canonicalJson: non-finite number at $.a[1].b c");
    }
}
