// SPDX-License-Identifier: Apache-2.0
//! `package.ts`: reading and writing OEF packages (SPEC.md §2, §10).
//!
//! Reading keeps everything it does not understand (unknown members, object
//! types, ops and parts) so that `write_oef_package(read_oef_package(bytes))`
//! loses nothing. Writing regenerates the manifest's `parts` and
//! `extensionsUsed` from the package's content, so they cannot drift.
//!
//! What a JavaScript engine decides for the TypeScript, this crate cannot
//! reproduce: the wording of a `JSON.parse` syntax error, `Date.parse` of a
//! `manifest.modified` that is not an RFC 3339 date-time, a string holding
//! half a surrogate pair. Each such place is documented where it occurs, and
//! reported (`ReadReport::unportable`, `WriteOptions::zip_modified`) so that a
//! JavaScript host can give its own answer.

use alloc::collections::{BTreeMap, BTreeSet};
use alloc::format;
use alloc::string::String;
use alloc::vec::Vec;

use crate::errors::{ErrorKind, OefError, Result};
use crate::extensions::{collect_extensions_used, namespace_from_path, PartNamespace};
use crate::json::{self, number_to_string, quote, stringify_or_undefined, Json};
use crate::packed::{
    decode_packed_ops, map_stitch_programs, pack_document, replace_program_member, thread_ids, PackDocumentOptions, PackageType, DEFAULT_PACK_MIN_POINTS,
    PACKED_STITCHES_MEDIA_TYPE, PACKED_STITCHES_PATH, PACKED_STITCHES_ROLE,
};
use crate::shape::assert_document_shape;
use crate::utf8::utf8_decode;
use crate::validate::{part_members, validate_package, validate_package_exact, OefIssue, PackagePart, PackageView, Severity};
use crate::zip::{write_zip, ZipCompression, ZipEntryInfo, ZipReadOptions, ZipReader, ZipWriteEntry, ZipWriteOptions};

/// The version of the format this crate reads and writes (`OEF_VERSION`).
pub const OEF_VERSION: &str = "0.1";

/// A package's media type, also the exact content of its `mimetype` entry
/// (`OEF_MEDIA_TYPE`, SPEC.md §2.2).
pub fn oef_media_type(package_type: PackageType) -> &'static str {
    match package_type {
        PackageType::Design => "application/vnd.oef.design+zip",
        PackageType::Font => "application/vnd.oef.font+zip",
    }
}

const MANIFEST_PATH: &str = "manifest.json";
const METADATA_PATH: &str = "metadata.json";
const MIMETYPE_PATH: &str = "mimetype";
const JSON_MEDIA_TYPE: &str = "application/json";

/// The generator written by default: this library (`OEF_LIBRARY_GENERATOR`).
pub fn oef_library_generator() -> Json {
    Json::Obj(alloc::vec![(String::from("name"), Json::string("@threadready/oef")), (String::from("version"), Json::string("0.1.0"))])
}

/// A binary part: a thumbnail, a preview, an asset, an extension part.
#[derive(Clone, Debug, PartialEq)]
pub struct BinaryPart {
    pub path: String,
    pub media_type: String,
    pub role: String,
    pub namespace: Option<String>,
    pub data: Vec<u8>,
}

/// A package in memory (`OefPackage`). The manifest, the metadata and the
/// document are JSON as it was read: nothing is lost on the way through.
#[derive(Clone, Debug, PartialEq)]
pub struct OefPackage {
    pub package_type: PackageType,
    pub manifest: Json,
    /// `Json::Null` where the TypeScript has `undefined` or `null`.
    pub metadata: Json,
    pub document: Json,
    pub parts: Vec<BinaryPart>,
}

fn part_namespaces<'a>(parts: &[&'a BinaryPart]) -> Vec<PartNamespace<'a>> {
    parts.iter().map(|p| PartNamespace { path: &p.path, role: &p.role, namespace: p.namespace.as_deref() }).collect()
}

// ── Creating ─────────────────────────────────────────────────────────

/// What `create_design_package` and `create_font_package` take besides the
/// document (`OefPackageInit`).
#[derive(Clone, Debug, Default)]
pub struct PackageInit {
    /// Default: `{}`.
    pub metadata: Option<Json>,
    /// Binary parts: thumbnail, previews, assets, extension parts.
    pub parts: Vec<BinaryPart>,
    /// Written as `manifest.generator`. Default: this library.
    pub generator: Option<Json>,
    /// `manifest.created`; `None` leaves it out. (The TypeScript's default is
    /// the time of the call; this crate has no clock, so the caller says.)
    pub created: Option<String>,
    /// `manifest.modified`. `None`: the same as `created`. `Some(None)` leaves it out.
    pub modified: Option<Option<String>>,
    /// `manifest.extensionsRequired`. Default: none (and SHOULD stay so, SPEC.md §2.4).
    pub extensions_required: Option<Vec<String>>,
}

/// A design package around `document`, with a manifest that matches its content.
pub fn create_design_package(document: Json, init: PackageInit) -> OefPackage {
    create_package(PackageType::Design, document, init)
}

/// A font package around `document`, with a manifest that matches its content.
pub fn create_font_package(document: Json, init: PackageInit) -> OefPackage {
    create_package(PackageType::Font, document, init)
}

fn create_package(package_type: PackageType, document: Json, init: PackageInit) -> OefPackage {
    let modified = match init.modified {
        None => init.created.clone(),
        Some(modified) => modified,
    };
    let mut manifest: Vec<(String, Json)> = alloc::vec![
        (String::from("oef"), Json::string(OEF_VERSION)),
        (String::from("type"), Json::string(package_type.name())),
        (String::from("document"), Json::string(package_type.document_path())),
        (String::from("generator"), init.generator.unwrap_or_else(oef_library_generator)),
    ];
    if let Some(created) = init.created {
        manifest.push((String::from("created"), Json::Str(created)));
    }
    if let Some(modified) = modified {
        manifest.push((String::from("modified"), Json::Str(modified)));
    }
    manifest.push((String::from("parts"), Json::array()));
    if let Some(required) = init.extensions_required {
        manifest.push((String::from("extensionsRequired"), Json::Arr(required.into_iter().map(Json::Str).collect())));
    }
    let mut pkg = OefPackage {
        package_type,
        manifest: Json::Obj(manifest),
        metadata: init.metadata.unwrap_or_else(Json::object),
        document,
        parts: init.parts,
    };
    pkg.manifest = refresh_manifest(&pkg);
    pkg
}

// ── Manifest ─────────────────────────────────────────────────────────

/// The package's manifest with `parts` and `extensionsUsed` regenerated from
/// its content. Every other member is kept, including unknown ones, and each
/// part entry keeps any unknown members it had.
///
/// A manifest that is not an object has no members to keep: the result is
/// `{ parts, extensionsUsed }`. (The TypeScript lists a string's or an
/// array's indices as members, and crashes on `null`.)
pub fn refresh_manifest(pkg: &OefPackage) -> Json {
    let parts: Vec<&BinaryPart> = pkg.parts.iter().collect();
    refreshed_manifest(pkg.package_type, &pkg.manifest, &pkg.metadata, &pkg.document, &parts)
}

fn refreshed_manifest(package_type: PackageType, manifest: &Json, metadata: &Json, document: &Json, parts: &[&BinaryPart]) -> Json {
    // The entries the manifest had, by path: the last one of a path wins.
    let mut previous: BTreeMap<&str, &Json> = BTreeMap::new();
    if let Some(Json::Arr(entries)) = manifest.get("parts") {
        for entry in entries {
            if let (true, Some(Json::Str(path))) = (entry.is_obj(), entry.get("path")) {
                previous.insert(path, entry);
            }
        }
    }
    let entry = |path: &str, media_type: &str, role: &str, namespace: Option<&str>| -> Json {
        let mut merged = match previous.get(path) {
            Some(Json::Obj(members)) => Json::Obj(members.clone()),
            _ => Json::object(),
        };
        merged.set("path", Json::string(path));
        merged.set("mediaType", Json::string(media_type));
        merged.set("role", Json::string(role));
        match namespace {
            Some(ns) => merged.set("namespace", Json::string(ns)),
            None => {
                merged.remove("namespace");
            }
        }
        merged
    };
    let mut entries: Vec<Json> = alloc::vec![
        entry(METADATA_PATH, JSON_MEDIA_TYPE, "metadata", None),
        entry(package_type.document_path(), JSON_MEDIA_TYPE, "document", None),
    ];
    for part in parts {
        let ns = match &part.namespace {
            Some(ns) => Some(ns.as_str()),
            None if part.role == "extension" => namespace_from_path(&part.path),
            None => None,
        };
        entries.push(entry(&part.path, &part.media_type, &part.role, ns));
    }
    let used: Vec<Json> = collect_extensions_used(document, metadata, &part_namespaces(parts)).into_iter().map(Json::Str).collect();

    // Keep the existing member order; put new members where the spec lists them.
    let mut out = Json::object();
    let mut entries = Some(Json::Arr(entries));
    let mut wrote_used = false;
    let has_used = manifest.has("extensionsUsed");
    for (key, value) in manifest.as_obj().unwrap_or(&[]) {
        if key == "parts" {
            if let Some(entries) = entries.take() {
                out.set("parts", entries);
            }
            if !wrote_used && !used.is_empty() && !has_used {
                out.set("extensionsUsed", Json::Arr(used.clone()));
                wrote_used = true;
            }
        } else if key == "extensionsUsed" {
            if !used.is_empty() {
                out.set("extensionsUsed", Json::Arr(used.clone()));
            }
            wrote_used = true;
        } else {
            out.set(key, value.clone());
        }
    }
    if let Some(entries) = entries.take() {
        out.set("parts", entries);
    }
    if !wrote_used && !used.is_empty() {
        out.set("extensionsUsed", Json::Arr(used));
    }
    out
}

// ── Writing ──────────────────────────────────────────────────────────

/// Where the ZIP timestamps come from.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum ZipModified {
    /// From `manifest.modified`, when it is an RFC 3339 date-time
    /// (`rfc3339_ms`); 1980-01-01 00:00 otherwise. The TypeScript asks
    /// `Date.parse`, which also reads forms each JavaScript engine defines for
    /// itself (`"Jan 5 2024"`) and forms without a UTC offset, which mean the
    /// host's local time: for those this crate writes 1980-01-01.
    Manifest,
    /// What the host's own `Date.parse(manifest.modified)` gave, in
    /// milliseconds since 1970-01-01 UTC; `None` when `manifest.modified` is
    /// not a string or not a date.
    Host(Option<f64>),
}

#[derive(Clone, Copy, Debug)]
pub struct WriteOptions {
    /// Indent JSON parts by two spaces. Default false (compact).
    pub pretty: bool,
    /// Compression for each entry other than `mimetype` (always stored). The
    /// default (`None`) deflates JSON and other uncompressed data, and stores
    /// media that is already compressed (PNG, JPEG, GIF, WebP, ZIP-based
    /// types). (The TypeScript also takes a function of the path and media
    /// type; a JavaScript host runs the TypeScript for that.)
    pub compression: Option<ZipCompression>,
    /// Pack stitch programs into a `stitches.bin` part (SPEC.md §5.5). Every
    /// program that can be packed and has at least `pack_min_points` points is
    /// packed; the rest stay inline. Default true.
    pub pack_stitches: bool,
    /// Leave programs with fewer points than this inline. Default (`None`) 16.
    pub pack_min_points: Option<f64>,
    /// DEFLATE level for deflated entries. Default (`None`) 9.
    pub deflate_level: Option<f64>,
    pub zip_modified: ZipModified,
}

impl Default for WriteOptions {
    fn default() -> Self {
        WriteOptions { pretty: false, compression: None, pack_stitches: true, pack_min_points: None, deflate_level: None, zip_modified: ZipModified::Manifest }
    }
}

/// JavaScript's `String.prototype.trim`: its white space and line terminators.
fn js_trim(text: &str) -> &str {
    text.trim_matches(|c: char| {
        matches!(c, '\t' | '\n' | '\u{b}' | '\u{c}' | '\r' | ' ' | '\u{a0}' | '\u{1680}' | '\u{2000}'..='\u{200a}' | '\u{2028}' | '\u{2029}' | '\u{202f}' | '\u{205f}' | '\u{3000}' | '\u{feff}')
    })
}

/// Media types stored rather than deflated by default: they are compressed already.
pub fn is_precompressed_media_type(media_type: &str) -> bool {
    let lower = media_type.to_lowercase();
    let t = js_trim(lower.split(';').next().unwrap_or(""));
    matches!(t, "image/png" | "image/jpeg" | "image/gif" | "image/webp" | "image/avif" | "application/zip" | "application/gzip" | "font/woff" | "font/woff2" | "audio/mpeg")
        || t.ends_with("+zip")
        || t.starts_with("video/")
}

/// Serialise a package. Entries are written in the order `mimetype`,
/// `manifest.json`, `metadata.json`, the document, `stitches.bin` (when
/// programs are packed, see `WriteOptions::pack_stitches`), then `pkg.parts`.
/// ZIP timestamps come from `manifest.modified` (else 1980-01-01 00:00), so
/// the same package always gives the same bytes.
pub fn write_oef_package(pkg: &OefPackage, options: &WriteOptions) -> Result<Vec<u8>> {
    let type_name = pkg.package_type.name();
    if !pkg.manifest.is_obj() {
        return Err(OefError::oef("Package has no manifest object"));
    }
    if pkg.manifest.get("type").and_then(Json::as_str) != Some(type_name) {
        return Err(OefError::oef(format!("manifest.type is {} but the package is a {}", stringify_or_undefined(pkg.manifest.get("type")), type_name)));
    }
    let document_path = pkg.package_type.document_path();
    if pkg.manifest.get("document").and_then(Json::as_str) != Some(document_path) {
        return Err(OefError::oef(format!(
            "manifest.document must be \"{}\" for a {} package, not {}",
            document_path,
            type_name,
            stringify_or_undefined(pkg.manifest.get("document"))
        )));
    }
    // Only this package's own entries: a design may keep an unknown part named font.json, and vice versa.
    for part in &pkg.parts {
        if [MIMETYPE_PATH, MANIFEST_PATH, METADATA_PATH, document_path].contains(&part.path.as_str()) {
            return Err(OefError::oef(format!("Part path \"{}\" is reserved for a package's own entries", part.path)));
        }
    }

    // Packed stitch programs (SPEC.md §5.5) go in a part of their own, first after the document.
    let mut packed_document: Option<Json> = None;
    let mut packed_part: Option<BinaryPart> = None;
    if options.pack_stitches {
        let min_points = options.pack_min_points.unwrap_or(DEFAULT_PACK_MIN_POINTS);
        if !(min_points >= 0.0) {
            return Err(OefError::oef(format!("packMinPoints must be 0 or more, not {}", number_to_string(min_points))));
        }
        let path = free_part_path(&pkg.parts, PACKED_STITCHES_PATH);
        if let Some(packed) = pack_document(pkg.package_type, &pkg.document, &PackDocumentOptions { part: Some(path.clone()), min_points: Some(min_points) }) {
            packed_document = Some(packed.document);
            packed_part = Some(BinaryPart { path, media_type: String::from(PACKED_STITCHES_MEDIA_TYPE), role: String::from(PACKED_STITCHES_ROLE), namespace: None, data: packed.data });
        }
    }
    let document = packed_document.as_ref().unwrap_or(&pkg.document);
    let parts: Vec<&BinaryPart> = packed_part.iter().chain(pkg.parts.iter()).collect();
    let manifest = refreshed_manifest(pkg.package_type, &pkg.manifest, &pkg.metadata, document, &parts);

    let choose = |media_type: &str| -> ZipCompression {
        match options.compression {
            Some(picked) => picked,
            None if is_precompressed_media_type(media_type) => ZipCompression::Store,
            None => ZipCompression::Deflate,
        }
    };
    let empty = Json::object();
    let metadata = if pkg.metadata.is_null() { &empty } else { &pkg.metadata };
    let manifest_text = stringify_json(&manifest, MANIFEST_PATH, options.pretty)?;
    let metadata_text = stringify_json(metadata, METADATA_PATH, options.pretty)?;
    let document_text = stringify_json(document, document_path, options.pretty)?;
    let mut entries: Vec<ZipWriteEntry<'_>> = alloc::vec![
        ZipWriteEntry { name: MIMETYPE_PATH, data: oef_media_type(pkg.package_type).as_bytes(), compression: Some(ZipCompression::Store) },
        ZipWriteEntry { name: MANIFEST_PATH, data: manifest_text.as_bytes(), compression: Some(choose(JSON_MEDIA_TYPE)) },
        ZipWriteEntry { name: METADATA_PATH, data: metadata_text.as_bytes(), compression: Some(choose(JSON_MEDIA_TYPE)) },
        ZipWriteEntry { name: document_path, data: document_text.as_bytes(), compression: Some(choose(JSON_MEDIA_TYPE)) },
    ];
    for part in &parts {
        entries.push(ZipWriteEntry { name: &part.path, data: &part.data, compression: Some(choose(&part.media_type)) });
    }

    let modified = match options.zip_modified {
        ZipModified::Host(ms) => ms.filter(|ms| ms.is_finite()),
        ZipModified::Manifest => manifest.get("modified").and_then(Json::as_str).and_then(rfc3339_ms),
    };
    write_zip(&entries, &ZipWriteOptions { modified, level: options.deflate_level, ..ZipWriteOptions::default() })
}

/// `preferred`, or `stem-2.ext`, `stem-3.ext`, … when a part already has that path.
fn free_part_path(parts: &[BinaryPart], preferred: &str) -> String {
    let taken: BTreeSet<&str> = parts.iter().map(|p| p.path.as_str()).collect();
    if !taken.contains(preferred) {
        return String::from(preferred);
    }
    let (stem, ext) = match preferred.rfind('.') {
        Some(dot) if dot > 0 => preferred.split_at(dot),
        _ => (preferred, ""),
    };
    let mut i: u64 = 2;
    loop {
        let candidate = format!("{}-{}{}", stem, i, ext);
        if !taken.contains(candidate.as_str()) {
            return candidate;
        }
        i += 1;
    }
}

fn days_in_month(year: i64, month: i64) -> i64 {
    match month {
        2 if (year % 4 == 0 && year % 100 != 0) || year % 400 == 0 => 29,
        2 => 28,
        4 | 6 | 9 | 11 => 30,
        _ => 31,
    }
}

/// Milliseconds since 1970-01-01 UTC of an RFC 3339 date-time,
/// `YYYY-MM-DDTHH:MM:SS[.fraction](Z|±HH:MM)` with a real calendar date and
/// time of day: the timestamps the specification gives a manifest, and the
/// part of what `Date.parse` reads that does not depend on the JavaScript
/// engine or on the host's time zone. `None` for anything else. Digits of the
/// fraction beyond milliseconds are dropped, as `Date.parse` drops them.
pub fn rfc3339_ms(text: &str) -> Option<f64> {
    let b = text.as_bytes();
    let number = |from: usize, len: usize| -> Option<i64> {
        let digits = b.get(from..from + len)?;
        if !digits.iter().all(u8::is_ascii_digit) {
            return None;
        }
        Some(digits.iter().fold(0i64, |v, d| v * 10 + i64::from(d - b'0')))
    };
    let is = |at: usize, c: u8| b.get(at) == Some(&c);
    let (year, month, day) = (number(0, 4)?, number(5, 2)?, number(8, 2)?);
    let (hour, minute, second) = (number(11, 2)?, number(14, 2)?, number(17, 2)?);
    if !(is(4, b'-') && is(7, b'-') && is(10, b'T') && is(13, b':') && is(16, b':')) {
        return None;
    }
    if !(1..=12).contains(&month) || day < 1 || day > days_in_month(year, month) || hour > 23 || minute > 59 || second > 59 {
        return None;
    }
    let mut at = 19;
    let mut millis = 0i64;
    if is(at, b'.') {
        at += 1;
        let start = at;
        while b.get(at).is_some_and(u8::is_ascii_digit) {
            if at - start < 3 {
                millis += i64::from(b[at] - b'0') * [100, 10, 1][at - start];
            }
            at += 1;
        }
        if at == start {
            return None;
        }
    }
    let offset_minutes = match b.get(at) {
        Some(b'Z') if at + 1 == b.len() => 0,
        Some(sign @ (b'+' | b'-')) if at + 6 == b.len() && is(at + 3, b':') => {
            let (hours, minutes) = (number(at + 1, 2)?, number(at + 4, 2)?);
            if hours > 23 || minutes > 59 {
                return None;
            }
            (hours * 60 + minutes) * if *sign == b'-' { -1 } else { 1 }
        }
        _ => return None,
    };
    // Days from 1970-01-01 to a proleptic Gregorian date.
    let y = if month <= 2 { year - 1 } else { year };
    let era = y.div_euclid(400);
    let year_of_era = y.rem_euclid(400);
    let day_of_year = (153 * (if month > 2 { month - 3 } else { month + 9 }) + 2) / 5 + day - 1;
    let day_of_era = year_of_era * 365 + year_of_era / 4 - year_of_era / 100 + day_of_year;
    let days = era * 146_097 + day_of_era - 719_468;
    let ms = days * 86_400_000 + hour * 3_600_000 + minute * 60_000 + second * 1000 + millis - offset_minutes * 60_000;
    Some(ms as f64)
}

/// `JSON.stringify`, refusing values that JSON cannot carry faithfully: here,
/// non-finite numbers.
fn stringify_json(value: &Json, part: &str, pretty: bool) -> Result<String> {
    assert_json_safe(value, part)?;
    Ok(if pretty { value.stringify_pretty(2) } else { value.stringify() })
}

fn not_finite(part: &str, path: &str, value: f64) -> OefError {
    OefError::oef(format!("{}{}: {} is not a finite number; JSON parts must hold finite numbers", part, path, number_to_string(value)))
}

/// The walk is the TypeScript's, a stack and not a recursion, so that the
/// number it names when there are several is the same one.
fn assert_json_safe(root: &Json, part: &str) -> Result<()> {
    // Nearly every value is safe: the walk below, which names the place, is for the one that is not.
    if !root.has_non_finite() {
        return Ok(());
    }
    let mut stack: Vec<(&Json, String)> = alloc::vec![(root, String::new())];
    while let Some((value, path)) = stack.pop() {
        match value {
            Json::Num(n) => {
                if !n.is_finite() {
                    return Err(not_finite(part, if path.is_empty() { "/" } else { &path }, *n));
                }
            }
            Json::Arr(items) => {
                for (i, item) in items.iter().enumerate() {
                    match item {
                        Json::Num(n) => {
                            if !n.is_finite() {
                                return Err(not_finite(part, &format!("{}/{}", path, i), *n));
                            }
                        }
                        Json::Arr(_) | Json::Obj(_) => stack.push((item, format!("{}/{}", path, i))),
                        _ => {}
                    }
                }
            }
            Json::Obj(entries) => {
                for (key, member) in entries {
                    if matches!(member, Json::Arr(_) | Json::Obj(_) | Json::Num(_)) {
                        stack.push((member, format!("{}/{}", path, key.replace('~', "~0").replace('/', "~1"))));
                    }
                }
            }
            _ => {}
        }
    }
    Ok(())
}

// ── Reading ──────────────────────────────────────────────────────────

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ReadOptions {
    /// The archive limits (`ZipReadOptions`).
    pub limits: ZipReadOptions,
    /// Read a 0.x package with a newer minor version than 0.1, with a warning.
    /// Default false: 0.x minors may break compatibility (SPEC.md §2.5).
    pub allow_newer_minor: bool,
    /// Refuse packages that break the container rules a reader can still work
    /// around: `mimetype` not first, compressed or with an extra field;
    /// `manifest.document` naming the wrong part; no `metadata.json`.
    /// Default true. When false these are warnings.
    pub strict: bool,
    /// Run `validate_package` and fail with an error of kind `Validation`
    /// when it finds errors. Default false.
    pub validate: bool,
    /// Deepest JSON nesting accepted in a JSON part. Default 256. Whatever
    /// this says, a part nested deeper than `json::MAX_DEPTH` is not read.
    pub max_json_depth: f64,
}

impl Default for ReadOptions {
    fn default() -> Self {
        ReadOptions { limits: ZipReadOptions::default(), allow_newer_minor: false, strict: true, validate: false, max_json_depth: 256.0 }
    }
}

/// What reading a package said besides its result.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct ReadReport {
    /// Non-fatal problems (newer minor version, unlisted parts, …), in the
    /// order the TypeScript gives them to `onWarning`. They are filled in
    /// whether reading succeeds or fails.
    pub warnings: Vec<String>,
    /// The issues `validate_package` found, when `ReadOptions::validate` and
    /// reading failed with an error of kind `Validation`
    /// (`OefValidationError.issues`).
    pub issues: Vec<OefIssue>,
    /// Set when the TypeScript's result for this package is something only a
    /// JavaScript engine has: why. A JavaScript host should then run the
    /// TypeScript instead of using this crate's result (or error), which is
    /// the best a Rust value can do:
    ///
    /// - the wording of a JSON syntax error is each engine's own;
    /// - a string with an unpaired surrogate escape (`"\ud800"`) is kept by
    ///   JavaScript and holds U+FFFD here;
    /// - a JSON part nested deeper than `json::MAX_DEPTH` (and allowed by
    ///   `max_json_depth`) is refused here;
    /// - an unlisted part named `*.constructor` gets `Object` itself as its
    ///   media type from the TypeScript's lookup table, and
    ///   `application/octet-stream` here;
    /// - with `ReadOptions::validate`, what `validate.rs` says depends on the
    ///   JavaScript engine for some packages (`validate_package_exact`).
    pub unportable: Option<&'static str>,
}

/// The package type from the first bytes of a file (SPEC.md §2.2, §13):
/// `PK\x03\x04`, a stored entry named `mimetype` at offset 30, and its media
/// type at offset 38. `None` when the bytes are not an OEF package.
pub fn sniff_oef_type(bytes: &[u8]) -> Option<PackageType> {
    if bytes.len() < 38 + oef_media_type(PackageType::Font).len() {
        return None;
    }
    if !bytes.starts_with(b"PK\x03\x04") {
        return None;
    }
    let u16_at = |o: usize| u32::from(bytes[o]) | (u32::from(bytes[o + 1]) << 8);
    let u32_at = |o: usize| u16_at(o) | (u16_at(o + 2) << 16);
    if u16_at(8) != 0 || u16_at(26) != 8 || u16_at(28) != 0 {
        return None;
    }
    if &bytes[30..38] != MIMETYPE_PATH.as_bytes() {
        return None;
    }
    let size = u32_at(18) as usize;
    let has_descriptor = u16_at(6) & 0x0008 != 0;
    for package_type in [PackageType::Design, PackageType::Font] {
        let media = oef_media_type(package_type).as_bytes();
        if bytes.len() < 38 + media.len() || &bytes[38..38 + media.len()] != media {
            continue;
        }
        if size == media.len() || (has_descriptor && size == 0) {
            return Some(package_type);
        }
    }
    None
}

/// Parse an OEF version string, `"<major>.<minor>"`: `(major, minor)`, as the
/// numbers JavaScript makes of them. `None` for anything else.
pub fn parse_oef_version(version: &Json) -> Option<(f64, f64)> {
    let (major, minor) = version.as_str()?.split_once('.')?;
    let number = |digits: &str| -> Option<f64> {
        let b = digits.as_bytes();
        if b.is_empty() || !b.iter().all(u8::is_ascii_digit) || (b[0] == b'0' && b.len() > 1) {
            return None;
        }
        digits.parse::<f64>().ok()
    };
    Some((number(major)?, number(minor)?))
}

/// Read a design or font package. See `ReadOptions`. Packed stitch programs
/// (SPEC.md §5.5) are expanded, so every program in the returned document has
/// `ops`; the `stitches` parts they were read from are left out of `parts` and
/// of the returned `manifest.parts`.
pub fn read_oef_package(bytes: &[u8], options: &ReadOptions, report: &mut ReadReport) -> Result<OefPackage> {
    let strict = options.strict;
    let max_depth = options.max_json_depth;

    let zip = ZipReader::new(bytes, &options.limits)?;

    // mimetype (SPEC.md §2.2)
    let mime_entry = zip.get(MIMETYPE_PATH).ok_or_else(|| OefError::oef("Not an OEF package: there is no \"mimetype\" entry"))?;
    let media_type = ascii_or_null(&zip.read(mime_entry)?);
    let package_type = [PackageType::Design, PackageType::Font].into_iter().find(|t| media_type.as_deref() == Some(oef_media_type(*t)));
    let package_type = match package_type {
        Some(t) => t,
        None => {
            let shown = media_type.as_deref().map_or_else(|| String::from("null"), quote);
            return Err(OefError::oef(format!("Not an OEF package: unknown media type {} in \"mimetype\"", shown)));
        }
    };
    let type_name = package_type.name();
    let first = zip.entries.iter().reduce(|a, b| if b.local_header_offset < a.local_header_offset { b } else { a });
    if !first.is_some_and(|first| core::ptr::eq(first, mime_entry)) || mime_entry.local_header_offset != 0 {
        lenient(strict, report, String::from("\"mimetype\" must be the first entry in the archive"))?;
    }
    if mime_entry.method != 0 {
        lenient(strict, report, String::from("\"mimetype\" must be stored, not compressed"))?;
    }
    if mime_entry.local_extra_length != 0 {
        lenient(strict, report, String::from("\"mimetype\" must not have an extra field"))?;
    }

    // manifest.json (SPEC.md §2.4, §2.5)
    if !zip.has(MANIFEST_PATH) {
        return Err(OefError::oef("Package has no manifest.json"));
    }
    let mut manifest = parse_json_part(&zip.read_name(MANIFEST_PATH)?, MANIFEST_PATH, max_depth, report)?;
    if !manifest.is_obj() {
        return Err(OefError::oef("manifest.json must hold a JSON object"));
    }
    check_version(manifest.get("oef"), options.allow_newer_minor, report)?;
    if manifest.get("type").and_then(Json::as_str) != Some(type_name) {
        return Err(OefError::oef(format!("manifest.json says type {} but \"mimetype\" says {}", stringify_or_undefined(manifest.get("type")), type_name)));
    }
    let document_path = package_type.document_path();
    if manifest.get("document").and_then(Json::as_str) != Some(document_path) {
        lenient(
            strict,
            report,
            format!("manifest.document must be \"{}\" for a {} package, not {}", document_path, type_name, stringify_or_undefined(manifest.get("document"))),
        )?;
    }
    // §2.4: a reader must know what the package requires, so a malformed list is not skipped over.
    match manifest.get("extensionsRequired") {
        None | Some(Json::Null) => {}
        Some(Json::Arr(list)) if list.iter().all(|ns| matches!(ns, Json::Str(_))) => {}
        Some(required) => return Err(OefError::oef(format!("manifest.extensionsRequired must be an array of namespaces, not {}", required.stringify()))),
    }

    // metadata.json (SPEC.md §3)
    let mut metadata = Json::object();
    if zip.has(METADATA_PATH) {
        let parsed = parse_json_part(&zip.read_name(METADATA_PATH)?, METADATA_PATH, max_depth, report)?;
        if !parsed.is_obj() {
            return Err(OefError::oef("metadata.json must hold a JSON object"));
        }
        metadata = parsed;
    } else {
        lenient(strict, report, String::from("Package has no metadata.json"))?;
    }

    // The document (SPEC.md §8, §9)
    if !zip.has(document_path) {
        return Err(OefError::oef(format!("{} package has no {}", if package_type == PackageType::Design { "Design" } else { "Font" }, document_path)));
    }
    let document = parse_json_part(&zip.read_name(document_path)?, document_path, max_depth, report)?;
    if !document.is_obj() {
        return Err(OefError::oef(format!("{} must hold a JSON object", document_path)));
    }
    check_required_members(package_type, &document, document_path)?;

    // The parts the manifest lists, by path, in the order their paths first appear.
    let mut listed: BTreeMap<&str, &Json> = BTreeMap::new();
    let mut listed_order: Vec<&str> = Vec::new();
    if let Some(Json::Arr(entries)) = manifest.get("parts") {
        for p in entries {
            if let (true, Some(Json::Str(path))) = (p.is_obj(), p.get("path")) {
                if listed.insert(path, p).is_none() {
                    listed_order.push(path);
                }
            }
        }
    }
    let own = [MIMETYPE_PATH, MANIFEST_PATH, METADATA_PATH, document_path];
    let listed_text = |path: &str, member: &str| -> Option<&str> { listed.get(path).and_then(|p| p.get(member)).and_then(Json::as_str) };

    // Packed stitch programs (SPEC.md §5.5) are expanded; the parts they came from are not kept.
    let mut consumed: BTreeSet<String> = BTreeSet::new();
    let expanded = {
        let threads = thread_ids(&document);
        let mut cache: BTreeMap<String, Vec<u8>> = BTreeMap::new();
        let mut failure: Option<OefError> = None;
        let mut expand = |program: &Json, pointer: &str| -> Result<Option<Json>> {
            let reference = match program.get("packed") {
                None | Some(Json::Null) => return Ok(None),
                Some(reference) => reference,
            };
            let place = format!("{}#{}", document_path, pointer);
            if !matches!(program.get("ops"), None | Some(Json::Null)) {
                return Err(OefError::oef(format!("{}: a program has \"ops\" or \"packed\", not both", place)));
            }
            if !reference.is_obj() {
                return Err(OefError::oef(format!("{}/packed must be an object with part, offset and length", place)));
            }
            let part = match reference.get("part") {
                Some(Json::Str(part)) if !part.is_empty() => part.as_str(),
                _ => return Err(OefError::oef(format!("{}/packed/part must be the path of a part", place))),
            };
            let mut range = [0.0f64; 2];
            for (slot, name) in range.iter_mut().zip(["offset", "length"]) {
                let value = reference.get(name);
                match value {
                    // An integer: every double from 2^52 up is one.
                    Some(Json::Num(n)) if *n >= 0.0 && *n <= 4_294_967_295.0 && *n == (*n as u64) as f64 => *slot = *n,
                    _ => return Err(OefError::oef(format!("{}/packed/{} must be an integer from 0 to 4294967295, not {}", place, name, stringify_or_undefined(value)))),
                }
            }
            if !cache.contains_key(part) {
                // The part's bytes, once its role is checked.
                let entry = if own.contains(&part) { None } else { zip.get(part) };
                let entry = match entry {
                    Some(entry) if !entry.is_directory => entry,
                    _ => return Err(OefError::oef(format!("{}: packed.part \"{}\" is not a part of this package", place, part))),
                };
                let role = listed_text(part, "role").unwrap_or_else(|| infer_part(part).role);
                if role == PACKED_STITCHES_ROLE {
                    consumed.insert(String::from(part));
                } else {
                    // Lenient: expand from it, but keep the part, which may hold something else too.
                    lenient(
                        strict,
                        report,
                        format!("{}: packed.part \"{}\" has role {}; packed programs must be in a part with role \"{}\"", place, part, quote(role), PACKED_STITCHES_ROLE),
                    )?;
                }
                cache.insert(String::from(part), zip.read(entry)?);
            }
            let data: &[u8] = cache.get(part).map_or(&[], Vec::as_slice);
            let start = range[0];
            let end = start + range[1];
            if end > data.len() as f64 {
                return Err(OefError::oef(format!(
                    "{}: packed bytes {} to {} are outside \"{}\", which has {} bytes",
                    place,
                    number_to_string(start),
                    number_to_string(end),
                    part,
                    data.len()
                )));
            }
            let ops = decode_packed_ops(data, &threads, start as usize, end as usize)
                .map_err(|e| OefError::oef(format!("{}: the packed program in \"{}\" is malformed: {}", place, part, e.message)))?;
            Ok(Some(replace_program_member(program, "packed", "ops", Json::Arr(ops))))
        };
        let expanded = map_stitch_programs(package_type, &document, &mut |program, pointer| {
            // The TypeScript throws out of the walk at the first failure.
            if failure.is_some() {
                return None;
            }
            match expand(program, pointer) {
                Ok(replacement) => replacement,
                Err(e) => {
                    failure = Some(e);
                    None
                }
            }
        })
        .into_owned();
        if let Some(e) = failure {
            return Err(e);
        }
        expanded
    };
    // What every reader computes with has the type the spec gives it (shape.rs): no null glyph,
    // no program without ops, no unitsPerMm of 0. Checked on the expanded programs.
    assert_document_shape(package_type, Some(&expanded), Some(document_path))?;

    // Every other entry is a part, kept as bytes.
    let mut parts: Vec<BinaryPart> = Vec::new();
    let mut by_offset: Vec<&ZipEntryInfo> = zip.entries.iter().collect();
    by_offset.sort_by_key(|e| e.local_header_offset);
    for entry in by_offset {
        if entry.is_directory || own.contains(&entry.name.as_str()) {
            continue;
        }
        let is_listed = listed.contains_key(entry.name.as_str());
        if !is_listed {
            report.warnings.push(format!("\"{}\" is not listed in manifest.parts", entry.name));
        }
        if consumed.contains(&entry.name) {
            continue;
        }
        let data = zip.read(entry)?;
        let inferred = infer_part(&entry.name);
        let media_type = match listed_text(&entry.name, "mediaType") {
            Some(media_type) => media_type,
            None => {
                if inferred.media_type_is_object {
                    report.unportable = Some("an unlisted part named *.constructor has no media type a Rust string can hold");
                }
                inferred.media_type
            }
        };
        let role = listed_text(&entry.name, "role").unwrap_or(inferred.role);
        let namespace = match listed_text(&entry.name, "namespace") {
            Some(ns) => Some(ns),
            None if is_listed => None,
            None => inferred.namespace,
        };
        if role == PACKED_STITCHES_ROLE {
            report.warnings.push(format!("\"{}\" has role \"{}\" but no program is packed in it; it is kept as it is", entry.name, PACKED_STITCHES_ROLE));
        }
        parts.push(BinaryPart { path: entry.name.clone(), media_type: String::from(media_type), role: String::from(role), namespace: namespace.map(String::from), data });
    }
    for path in listed_order {
        if path != METADATA_PATH && path != document_path && !zip.has(path) {
            report.warnings.push(format!("manifest.parts lists \"{}\", which is not in the archive", path));
        }
    }
    // The in-memory manifest describes the in-memory package, which has no packed parts.
    if !consumed.is_empty() {
        if let Some(Json::Arr(entries)) = manifest.get_mut("parts") {
            entries.retain(|p| !matches!((p.is_obj(), p.get("path")), (true, Some(Json::Str(path))) if consumed.contains(path)));
        }
    }

    let pkg = OefPackage { package_type, manifest, metadata, document: expanded, parts };
    if options.validate {
        let issues = package_issues(&pkg, report);
        if issues.iter().any(|i| i.severity == Severity::Error) {
            let error = validation_error(&issues);
            report.issues = issues;
            return Err(error);
        }
    }
    Ok(pkg)
}

/// Read a design package (`.oed`); an `OefError` if the bytes hold a font.
pub fn read_oef_design(bytes: &[u8], options: &ReadOptions, report: &mut ReadReport) -> Result<OefPackage> {
    let pkg = read_oef_package(bytes, options, report)?;
    if pkg.package_type != PackageType::Design {
        return Err(OefError::oef("Expected a design package (.oed), but this is a font package (.oef)"));
    }
    Ok(pkg)
}

/// Read a font package (`.oef`); an `OefError` if the bytes hold a design.
pub fn read_oef_font(bytes: &[u8], options: &ReadOptions, report: &mut ReadReport) -> Result<OefPackage> {
    let pkg = read_oef_package(bytes, options, report)?;
    if pkg.package_type != PackageType::Font {
        return Err(OefError::oef("Expected a font package (.oef), but this is a design package (.oed)"));
    }
    Ok(pkg)
}

/// `validatePackage(pkg)`. Where its answer depends on the JavaScript engine
/// (`validate.rs` says where), the report says so.
fn package_issues(pkg: &OefPackage, report: &mut ReadReport) -> Vec<OefIssue> {
    let package_type = Json::string(pkg.package_type.name());
    let members: Vec<Json> = pkg.parts.iter().map(|p| part_members(&p.path, &p.media_type, &p.role, p.namespace.as_deref())).collect();
    let parts: Vec<PackagePart<'_>> = pkg.parts.iter().zip(&members).map(|(p, members)| PackagePart { members, data: Some(&p.data) }).collect();
    let view = PackageView { package_type: Some(&package_type), manifest: Some(&pkg.manifest), metadata: Some(&pkg.metadata), document: Some(&pkg.document), parts: Some(&parts) };
    match validate_package_exact(&view) {
        Some(issues) => issues,
        None => {
            report.unportable = Some("what validation says of this package depends on the JavaScript engine");
            validate_package(&view)
        }
    }
}

/// The error `readOefPackage(..., { validate: true })` raises for `issues`
/// (`new OefValidationError(issues)`): kind `Validation`, with its message.
pub fn validation_error(issues: &[OefIssue]) -> OefError {
    let errors: Vec<&OefIssue> = issues.iter().filter(|i| i.severity == Severity::Error).collect();
    let shown: Vec<String> = errors
        .iter()
        .take(5)
        .map(|i| {
            let part = match i.part.as_deref() {
                Some(part) if !part.is_empty() => format!("{}#", part),
                _ => String::new(),
            };
            format!("{}{}: {}", part, if i.path.is_empty() { "/" } else { &i.path }, i.message)
        })
        .collect();
    OefError::new(ErrorKind::Validation, format!("Package has {} error(s): {}{}", errors.len(), shown.join("; "), if errors.len() > 5 { "; …" } else { "" }))
}

/// A problem a strict reader refuses and a lenient one warns about.
fn lenient(strict: bool, report: &mut ReadReport, message: String) -> Result<()> {
    if strict {
        return Err(OefError::oef(message));
    }
    report.warnings.push(message);
    Ok(())
}

fn check_version(version: Option<&Json>, allow_newer_minor: bool, report: &mut ReadReport) -> Result<()> {
    let (major, minor) = match version.and_then(parse_oef_version) {
        Some(v) => v,
        None => return Err(OefError::oef(format!("manifest.oef must be a version \"<major>.<minor>\", not {}", stringify_or_undefined(version)))),
    };
    let text = version.and_then(Json::as_str).unwrap_or("");
    // This reader implements 0.1.
    let (supported_major, supported_minor) = (0.0, 1.0);
    if major != supported_major {
        return Err(OefError::oef(format!("OEF {} is not supported: this reader implements major version {} (OEF {})", text, number_to_string(supported_major), OEF_VERSION)));
    }
    if minor == supported_minor {
        return Ok(());
    }
    if minor > supported_minor && allow_newer_minor {
        report.warnings.push(format!("This package is OEF {}, newer than {}; members and object types this reader does not know are kept but ignored", text, OEF_VERSION));
        return Ok(());
    }
    Err(OefError::oef(format!(
        "OEF {} is not supported: this reader implements OEF {}, and 0.x minor versions may break compatibility{}",
        text,
        OEF_VERSION,
        if minor > supported_minor { " (pass allowNewerMinor to try anyway)" } else { "" }
    )))
}

fn check_required_members(package_type: PackageType, document: &Json, path: &str) -> Result<()> {
    let required: &[(&str, &str)] = match package_type {
        PackageType::Design => &[("unitsPerMm", "number"), ("threads", "array"), ("objects", "array")],
        PackageType::Font => &[("unitsPerMm", "number"), ("family", "string"), ("kind", "string"), ("metrics", "object"), ("threads", "array"), ("glyphs", "array")],
    };
    let mut problems: Vec<String> = Vec::new();
    for (member, kind) in required {
        let value = document.get(member);
        let ok = match (*kind, value) {
            ("array", Some(Json::Arr(_))) | ("object", Some(Json::Obj(_))) | ("number", Some(Json::Num(_))) | ("string", Some(Json::Str(_))) => true,
            _ => false,
        };
        if !ok {
            problems.push(match value {
                None => format!("\"{}\" is missing", member),
                Some(_) => format!("\"{}\" must be {} {}", member, if matches!(*kind, "array" | "object") { "an" } else { "a" }, kind),
            });
        }
    }
    if problems.is_empty() {
        Ok(())
    } else {
        Err(OefError::oef(format!("{} is missing required members: {}", path, problems.join(", "))))
    }
}

fn parse_json_part(bytes: &[u8], path: &str, max_depth: f64, report: &mut ReadReport) -> Result<Json> {
    if bytes.starts_with(&[0xef, 0xbb, 0xbf]) {
        return Err(OefError::oef(format!("{} starts with a byte order mark; JSON parts must be UTF-8 without one", path)));
    }
    let text = utf8_decode(bytes, true).map_err(|e| OefError::oef(format!("{} is not valid UTF-8: {}", path, e.message)))?;
    let depth = json_depth(&text);
    if depth as f64 > max_depth {
        return Err(OefError::oef(format!("{} nests {} levels deep, more than the limit of {}", path, depth, number_to_string(max_depth))));
    }
    let mut notes = json::ParseNotes::default();
    match json::parse_with_notes(&text, &mut notes) {
        Ok(value) => {
            if notes.lone_surrogate {
                report.unportable = Some("a string holds an unpaired surrogate escape, which a Rust string cannot");
            }
            Ok(value)
        }
        Err(e) => {
            report.unportable = Some(if e.too_deep { "a JSON part nests deeper than this crate reads" } else { "the message of a JSON syntax error is the JavaScript engine's own" });
            Err(OefError::oef(format!("{} is not valid JSON: {}", path, e.message)))
        }
    }
}

/// Maximum bracket nesting in JSON text, ignoring brackets inside strings.
fn json_depth(text: &str) -> usize {
    let mut depth: i64 = 0;
    let mut max: i64 = 0;
    let mut in_string = false;
    let mut bytes = text.bytes();
    while let Some(c) = bytes.next() {
        if in_string {
            if c == b'\\' {
                // The escaped character, whatever it is. (Never part of a
                // bracket or a quote when it is more than one byte long.)
                bytes.next();
            } else if c == b'"' {
                in_string = false;
            }
        } else if c == b'"' {
            in_string = true;
        } else if c == b'{' || c == b'[' {
            depth += 1;
            if depth > max {
                max = depth;
            }
        } else if c == b'}' || c == b']' {
            depth -= 1;
        }
    }
    max as usize
}

fn ascii_or_null(bytes: &[u8]) -> Option<String> {
    if bytes.len() > 128 || bytes.iter().any(|b| !(0x20..=0x7e).contains(b)) {
        return None;
    }
    Some(bytes.iter().map(|&b| b as char).collect())
}

struct InferredPart<'a> {
    role: &'static str,
    media_type: &'static str,
    namespace: Option<&'a str>,
    /// The TypeScript's table lookup found `Object.prototype.constructor`.
    media_type_is_object: bool,
}

/// Best guess at an unlisted entry's role and media type, from its path.
fn infer_part(path: &str) -> InferredPart<'_> {
    // /\.([A-Za-z0-9]+)$/: ASCII letters and digits after the last dot.
    let ext = match path.rfind('.') {
        Some(dot) if dot + 1 < path.len() && path[dot + 1..].bytes().all(|b| b.is_ascii_alphanumeric()) => path[dot + 1..].to_ascii_lowercase(),
        _ => String::new(),
    };
    let media_type = match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "svg" => "image/svg+xml",
        "json" => "application/json",
        "txt" => "text/plain",
        "md" => "text/markdown",
        "xml" => "application/xml",
        "pdf" => "application/pdf",
        "oed" => "application/vnd.oef.design+zip",
        "oef" => "application/vnd.oef.font+zip",
        _ => "application/octet-stream",
    };
    let media_type_is_object = ext == "constructor";
    if path == "thumbnail.png" {
        return InferredPart { role: "thumbnail", media_type: "image/png", namespace: None, media_type_is_object: false };
    }
    if path == PACKED_STITCHES_PATH {
        return InferredPart { role: PACKED_STITCHES_ROLE, media_type: PACKED_STITCHES_MEDIA_TYPE, namespace: None, media_type_is_object: false };
    }
    if path.starts_with("previews/") {
        return InferredPart { role: "preview", media_type, namespace: None, media_type_is_object };
    }
    if let Some(ns) = namespace_from_path(path) {
        return InferredPart { role: "extension", media_type, namespace: Some(ns), media_type_is_object };
    }
    InferredPart { role: "asset", media_type, namespace: None, media_type_is_object }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rfc3339() {
        assert_eq!(rfc3339_ms("1970-01-01T00:00:00Z"), Some(0.0));
        assert_eq!(rfc3339_ms("2024-02-29T13:45:59Z"), Some(1_709_214_359_000.0));
        assert_eq!(rfc3339_ms("2024-02-29T13:45:59.1239+05:30"), Some(1_709_194_559_123.0));
        assert_eq!(rfc3339_ms("0000-01-01T00:00:00-00:00"), Some(-62_167_219_200_000.0));
        for bad in ["2023-02-29T00:00:00Z", "2024-01-01", "2024-01-01T00:00:00", "2024-01-01t00:00:00Z", "2024-01-01T24:00:00Z", "2024-01-01T00:00:00.Z", "2024-01-01T00:00:00Zx", "Jan 5 2024"] {
            assert_eq!(rfc3339_ms(bad), None, "{}", bad);
        }
    }

    fn sample() -> OefPackage {
        let mut xy = alloc::vec::Vec::new();
        for i in 0..40 {
            xy.push(Json::Num(f64::from(i * 7 % 50)));
            xy.push(Json::Num(f64::from(i * 3)));
        }
        let mut document = json::parse(
            r##"{"unitsPerMm":10,"threads":[{"id":"t1","color":"#102030"}],"objects":[{"id":"a","type":"stitches","thread":"t1","stitches":{"ops":[{"op":"color","thread":"t1"},{"op":"stitch","xy":[]},{"op":"trim"}]},"extensions":{"com.example.one":{"k":1}}}]}"##,
        )
        .unwrap();
        if let Some(Json::Arr(objects)) = document.get_mut("objects") {
            if let Some(Json::Arr(ops)) = objects[0].get_mut("stitches").and_then(|p| p.get_mut("ops")) {
                ops[1].set("xy", Json::Arr(xy));
            }
        }
        let init = PackageInit {
            created: Some(String::from("2026-11-04T18:30:00Z")),
            parts: alloc::vec![BinaryPart { path: String::from("thumbnail.png"), media_type: String::from("image/png"), role: String::from("thumbnail"), namespace: None, data: alloc::vec![1, 2, 3] }],
            ..PackageInit::default()
        };
        create_design_package(document, init)
    }

    #[test]
    fn writes_and_reads_back() {
        let pkg = sample();
        assert_eq!(
            pkg.manifest.stringify(),
            r#"{"oef":"0.1","type":"design","document":"design.json","generator":{"name":"@threadready/oef","version":"0.1.0"},"created":"2026-11-04T18:30:00Z","modified":"2026-11-04T18:30:00Z","parts":[{"path":"metadata.json","mediaType":"application/json","role":"metadata"},{"path":"design.json","mediaType":"application/json","role":"document"},{"path":"thumbnail.png","mediaType":"image/png","role":"thumbnail"}],"extensionsUsed":["com.example.one"]}"#
        );
        let bytes = write_oef_package(&pkg, &WriteOptions::default()).unwrap();
        assert_eq!(sniff_oef_type(&bytes), Some(PackageType::Design));
        // The program was packed into a part of its own, which reading takes back out.
        let zip = ZipReader::new(&bytes, &ZipReadOptions::default()).unwrap();
        assert_eq!(zip.entries.iter().map(|e| e.name.as_str()).collect::<Vec<_>>(), ["mimetype", "manifest.json", "metadata.json", "design.json", "stitches.bin", "thumbnail.png"]);
        let mut report = ReadReport::default();
        let read = read_oef_design(&bytes, &ReadOptions { validate: true, ..ReadOptions::default() }, &mut report).unwrap();
        assert_eq!(report, ReadReport::default());
        assert_eq!(read, pkg);
        // The same bytes every time, and through a second round.
        assert_eq!(write_oef_package(&read, &WriteOptions::default()).unwrap(), bytes);
        assert_eq!(read_oef_font(&bytes, &ReadOptions::default(), &mut report).unwrap_err().message, "Expected a font package (.oef), but this is a design package (.oed)");
    }

    #[test]
    fn refuses_and_warns() {
        let mut pkg = sample();
        pkg.parts.push(BinaryPart { path: String::from("manifest.json"), media_type: String::from("x/y"), role: String::from("asset"), namespace: None, data: alloc::vec![] });
        assert_eq!(write_oef_package(&pkg, &WriteOptions::default()).unwrap_err().message, "Part path \"manifest.json\" is reserved for a package's own entries");
        pkg.parts.pop();
        pkg.document.set("unitsPerMm", Json::Num(f64::INFINITY));
        let e = write_oef_package(&pkg, &WriteOptions::default()).unwrap_err();
        assert_eq!((e.kind, e.message.as_str()), (ErrorKind::Oef, "design.json/unitsPerMm: Infinity is not a finite number; JSON parts must hold finite numbers"));

        // An entry the manifest does not list is kept, with a warning; a syntax error is the engine's to word.
        let pkg = sample();
        let manifest = pkg.manifest.stringify();
        let entries = [
            ZipWriteEntry { name: "mimetype", data: b"application/vnd.oef.design+zip", compression: Some(ZipCompression::Store) },
            ZipWriteEntry { name: "manifest.json", data: manifest.as_bytes(), compression: None },
            ZipWriteEntry { name: "design.json", data: b"{\"unitsPerMm\":10,\"threads\":[],\"objects\":[]}", compression: None },
            ZipWriteEntry { name: "notes.txt", data: b"hello", compression: None },
        ];
        let bytes = write_zip(&entries, &ZipWriteOptions::default()).unwrap();
        let mut report = ReadReport::default();
        assert_eq!(read_oef_package(&bytes, &ReadOptions::default(), &mut report).unwrap_err().message, "Package has no metadata.json");
        let mut report = ReadReport::default();
        let read = read_oef_package(&bytes, &ReadOptions { strict: false, ..ReadOptions::default() }, &mut report).unwrap();
        assert_eq!(report.warnings, ["Package has no metadata.json", "\"notes.txt\" is not listed in manifest.parts", "manifest.parts lists \"thumbnail.png\", which is not in the archive"]);
        assert_eq!((read.parts[0].role.as_str(), read.parts[0].media_type.as_str()), ("asset", "text/plain"));

        let mut broken = entries;
        broken[2].data = b"{\"unitsPerMm\":10,}";
        let bytes = write_zip(&broken, &ZipWriteOptions::default()).unwrap();
        let mut report = ReadReport::default();
        assert!(read_oef_package(&bytes, &ReadOptions { strict: false, ..ReadOptions::default() }, &mut report).is_err());
        assert!(report.unportable.is_some());
    }

    #[test]
    fn small_things() {
        assert!(is_precompressed_media_type(" Image/PNG ; q=1"));
        assert!(is_precompressed_media_type("application/vnd.oef.font+zip"));
        assert!(!is_precompressed_media_type("application/json"));
        assert_eq!(parse_oef_version(&Json::string("0.1")), Some((0.0, 1.0)));
        assert_eq!(parse_oef_version(&Json::string("01.1")), None);
        assert_eq!(parse_oef_version(&Json::string("1.")), None);
        assert_eq!(json_depth(r#"{"a":"[\"[","b":[[1]]}"#), 3);
        assert_eq!(infer_part("extensions/a.b/x.PNG").media_type, "image/png");
        assert_eq!(infer_part("extensions/a.b/x.PNG").namespace, Some("a.b"));
        assert_eq!(infer_part("a.b-c").media_type, "application/octet-stream");
    }
}
