// SPDX-License-Identifier: Apache-2.0
//! `digest.ts`: digests (SPEC.md §4.8), how caches and bound extension data
//! are checked against the content they were generated from.
//!
//! Where the TypeScript would crash with a `TypeError` (a `null` where an
//! object is read, `objects` that is not an array), these return an error of
//! kind `Type`.

use alloc::format;
use alloc::string::String;
use alloc::vec::Vec;

use crate::errors::{OefError, Result};
use crate::jcs::canonical_json;
use crate::json::Json;
use crate::sha256::sha256_hex;

/// Members removed from an object to get its digest form.
pub const DIGEST_EXCLUDED_MEMBERS: [&str; 4] = ["stitches", "extensions", "name", "locked"];

/// A copy of a JSON value without object members whose value is `null`, at
/// every depth (SPEC.md §4.8: absent and `null` mean the same, §1.3). Array
/// elements are kept.
pub fn strip_null_members(value: &Json) -> Json {
    match value {
        Json::Arr(items) => Json::Arr(items.iter().map(strip_null_members).collect()),
        Json::Obj(entries) => Json::Obj(entries.iter().filter(|(_, member)| !member.is_null()).map(|(key, member)| (key.clone(), strip_null_members(member))).collect()),
        other => other.clone(),
    }
}

/// `sha256:<hex>` of raw bytes (used for font file digests, SPEC.md §6.7).
pub fn digest_bytes(bytes: &[u8]) -> String {
    format!("sha256:{}", sha256_hex(bytes))
}

/// `sha256:<hex>` of the JCS form of a JSON value. An `Error` on a
/// non-finite number (`canonical_json`).
pub fn digest_json(value: &Json) -> Result<String> {
    Ok(digest_bytes(canonical_json(value)?.as_bytes()))
}

/// `digest_json` after removing `null` members (the digests of SPEC.md §4.8).
fn digest_content(value: &Json) -> Result<String> {
    digest_json(&strip_null_members(value))
}

/// `Object.entries(value)` of something that is not a plain object: an array's
/// elements and a string's UTF-16 code units under their indices, nothing for
/// a number or a boolean, a `TypeError` for `null`.
fn entries_of(value: &Json) -> Result<Vec<(String, Json)>> {
    match value {
        Json::Null => Err(OefError::type_error("Cannot convert undefined or null to object")),
        Json::Obj(entries) => Ok(entries.clone()),
        Json::Arr(items) => Ok(items.iter().enumerate().map(|(i, item)| (format!("{}", i), item.clone())).collect()),
        Json::Str(text) => {
            // One member per UTF-16 code unit: half a surrogate pair is not a Rust string.
            if text.chars().any(|c| c.len_utf16() > 1) {
                return Err(OefError::type_error("a string with characters outside the Basic Multilingual Plane cannot be split into UTF-16 code units"));
            }
            Ok(text.chars().enumerate().map(|(i, c)| (format!("{}", i), Json::Str(String::from(c)))).collect())
        }
        Json::Num(_) | Json::Bool(_) => Ok(Vec::new()),
    }
}

/// The digest form of an object: without the members that do not change how
/// it sews, recursively through `children`. A `stitches` object keeps its
/// `stitches`, which are its content rather than a cache (SPEC.md §4.8, §6.8).
/// `hidden` is kept: hiding an object changes what its group or design sews.
pub fn object_digest_form(object: &Json) -> Result<Json> {
    let keep_stitches = object.get("type").and_then(Json::as_str) == Some("stitches");
    let mut form: Vec<(String, Json)> = Vec::new();
    for (key, value) in entries_of(object)? {
        let skip = if key == "stitches" { !keep_stitches } else { DIGEST_EXCLUDED_MEMBERS.contains(&key.as_str()) };
        if skip {
            continue;
        }
        let member = match value {
            Json::Arr(children) if key == "children" => {
                let mut mapped = Vec::with_capacity(children.len());
                for child in children {
                    mapped.push(match child {
                        Json::Arr(_) | Json::Obj(_) => object_digest_form(&child)?,
                        other => other,
                    });
                }
                Json::Arr(mapped)
            }
            other => other,
        };
        form.push((key, member));
    }
    Ok(Json::Obj(form))
}

/// The digest of an object (SPEC.md §4.8).
pub fn object_digest(object: &Json) -> Result<String> {
    digest_content(&object_digest_form(object)?)
}

/// `(value ?? []).map(f)`: the elements of an array, none for a missing or
/// `null` member, a `TypeError` for anything else.
fn list_or_empty<'a>(value: Option<&'a Json>, what: &str) -> Result<&'a [Json]> {
    match value {
        None | Some(Json::Null) => Ok(&[]),
        Some(Json::Arr(items)) => Ok(items),
        Some(_) => Err(OefError::type_error(format!("{}.map is not a function", what))),
    }
}

/// The glyph digest (SPEC.md §4.8): its objects' digest forms, its advance and
/// its stitch sets (without their `extensions`). Bound extension data on a
/// glyph is checked against it.
pub fn glyph_digest(glyph: &Json) -> Result<String> {
    if glyph.is_null() {
        return Err(OefError::type_error("Cannot read properties of null (reading 'objects')"));
    }
    let mut objects = Vec::new();
    for object in list_or_empty(glyph.get("objects"), "(glyph.objects ?? [])")? {
        objects.push(object_digest_form(object)?);
    }
    let mut stitches = Vec::new();
    for set in list_or_empty(glyph.get("stitches"), "(glyph.stitches ?? [])")? {
        if set.is_null() {
            return Err(OefError::type_error("Cannot destructure 'set' as it is null."));
        }
        let rest: Vec<(String, Json)> = entries_of(set)?.into_iter().filter(|(key, _)| key != "extensions").collect();
        stitches.push(Json::Obj(rest));
    }
    let mut content = alloc::vec![(String::from("objects"), Json::Arr(objects))];
    if let Some(advance) = glyph.get("advance") {
        content.push((String::from("advance"), advance.clone()));
    }
    content.push((String::from("stitches"), Json::Arr(stitches)));
    digest_content(&Json::Obj(content))
}

/// The design digest: the objects' digest forms and the document members
/// every object's stitches depend on (SPEC.md §4.8).
pub fn design_digest(design: &Json) -> Result<String> {
    let list = match design.get("objects") {
        Some(Json::Arr(items)) => items,
        _ if design.is_null() => return Err(OefError::type_error("Cannot read properties of null (reading 'objects')")),
        None => return Err(OefError::type_error("Cannot read properties of undefined (reading 'map')")),
        Some(Json::Null) => return Err(OefError::type_error("Cannot read properties of null (reading 'map')")),
        Some(_) => return Err(OefError::type_error("design.objects.map is not a function")),
    };
    let mut objects = Vec::with_capacity(list.len());
    for object in list {
        objects.push(object_digest_form(object)?);
    }
    let mut content = alloc::vec![(String::from("objects"), Json::Arr(objects))];
    for key in ["machine", "unitsPerMm", "defaults"] {
        if let Some(member) = design.get(key) {
            content.push((String::from(key), member.clone()));
        }
    }
    digest_content(&Json::Obj(content))
}

/// Whether a cache is current for an owner whose digest is `owner_digest`.
/// A cache with no `sourceDigest` is treated as current only when
/// `trust_undigested` (SPEC.md §5.4: it MAY be used; the TypeScript's default
/// is true). `program` is `None` for `undefined`.
pub fn is_cache_current(program: Option<&Json>, owner_digest: &str, trust_undigested: bool) -> bool {
    let program = match program {
        // `!program`: the values JavaScript takes for false.
        None | Some(Json::Null) | Some(Json::Bool(false)) => return false,
        Some(Json::Num(n)) if *n == 0.0 || n.is_nan() => return false,
        Some(Json::Str(s)) if s.is_empty() => return false,
        Some(program) => program,
    };
    match program.get("sourceDigest") {
        None => trust_undigested,
        Some(Json::Str(digest)) => digest == owner_digest,
        Some(_) => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::json::parse;

    #[test]
    fn digest_forms() {
        let object = parse(r#"{"type":"fill","name":"n","locked":true,"hidden":true,"stitches":{"ops":[]},"extensions":{},"children":[{"type":"stitches","stitches":{"ops":[]},"name":"x"},null,5,["a"]]}"#).unwrap();
        assert_eq!(
            object_digest_form(&object).unwrap().stringify(),
            r#"{"type":"fill","hidden":true,"children":[{"type":"stitches","stitches":{"ops":[]}},null,5,{"0":"a"}]}"#
        );
        assert_eq!(strip_null_members(&parse(r#"{"a":null,"b":[null,{"c":null,"d":1}]}"#).unwrap()).stringify(), r#"{"b":[null,{"d":1}]}"#);
        assert_eq!(digest_json(&parse("{}").unwrap()).unwrap(), "sha256:44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a");
        assert!(object_digest_form(&Json::Null).is_err());
    }
}
