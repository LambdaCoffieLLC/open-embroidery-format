// SPDX-License-Identifier: Apache-2.0
//! `validate.ts`: validation of OEF documents and packages.
//!
//! Errors are breaches of what SPEC.md states as a MUST (or as the type of a
//! member); warnings are cheap SHOULD checks and things a reader skips
//! (unknown object types, ops and enum values). This is not a JSON Schema
//! engine: the schemas check structure, this checks meaning (references,
//! uniqueness, path syntax, ranges).
//!
//! Paths are JSON Pointers (RFC 6901) into the part named by `part`.
//!
//! The issues are the TypeScript's: the same ones, in the same order, with
//! the same text. Two of its checks depend on the JavaScript engine it runs
//! in, and are answered here as far as they can be without one; the
//! `*_exact` functions return `None` for an input where that makes a
//! difference (a JavaScript host then runs the TypeScript):
//!
//! - A manifest's `created` and `modified` are compared through `Date.parse`,
//!   even when one of them is not the RFC 3339 date-time the manifest must
//!   hold (and was reported as such). What `Date.parse` makes of other text
//!   is the engine's own business, and often the host's time zone's. Here
//!   only RFC 3339 date-times are read; anything else is not a date, and
//!   `modified is earlier than created` is not reported for it.
//! - A design's cache is checked against the design's digest, which the
//!   TypeScript computes even over an `objects` list holding a string (an
//!   error, reported): it digests the string's UTF-16 code units, and those of
//!   a character outside the Basic Multilingual Plane are not strings in
//!   Rust. No digest is computed then, and `the cache is stale` is not
//!   reported.

use alloc::collections::{BTreeMap, BTreeSet};
use alloc::format;
use alloc::string::String;
use alloc::vec::Vec;

use crate::digest::{design_digest, object_digest};
use crate::extensions::{collect_extensions_used, is_valid_namespace, namespace_from_path, PartNamespace};
use crate::json::{number_to_string, stringify, stringify_or_undefined, Json};
use crate::packed::{decode_packed_ops, for_each_stitch_program, thread_ids, PackageType, PACKED_STITCHES_MEDIA_TYPE, PACKED_STITCHES_ROLE};
use crate::path_data::{math, parse_path_data, PathCommand};
use crate::stitch_program::to_number;
use crate::zip::zip_name_problem;

/// The format version this validator implements (`OEF_VERSION`).
const OEF_VERSION: &str = "0.1";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Severity {
    Error,
    Warning,
}

impl Severity {
    /// `"error"` or `"warning"`.
    pub fn as_str(self) -> &'static str {
        match self {
            Severity::Error => "error",
            Severity::Warning => "warning",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct OefIssue {
    pub severity: Severity,
    /// JSON Pointer to the member, `""` for the whole part.
    pub path: String,
    pub message: String,
    /// The package part the path points into, or `"parts"` for the package's
    /// list of parts itself (set by `validate_package`).
    pub part: Option<String>,
}

/// Whether the issues include at least one error.
pub fn has_errors(issues: &[OefIssue]) -> bool {
    issues.iter().any(|i| i.severity == Severity::Error)
}

// ── Plumbing ─────────────────────────────────────────────────────────

struct Checker {
    issues: Vec<OefIssue>,
    /// False once an answer depended on something only a JavaScript engine has (see the module comment).
    exact: bool,
}

impl Checker {
    fn new() -> Self {
        Checker { issues: Vec::new(), exact: true }
    }
    fn error(&mut self, path: impl Into<String>, message: impl Into<String>) {
        self.issues.push(OefIssue { severity: Severity::Error, path: path.into(), message: message.into(), part: None });
    }
    fn warn(&mut self, path: impl Into<String>, message: impl Into<String>) {
        self.issues.push(OefIssue { severity: Severity::Warning, path: path.into(), message: message.into(), part: None });
    }
}

/// `base/key`, the key escaped as RFC 6901 escapes it.
fn ptr(base: &str, key: &str) -> String {
    let mut out = String::with_capacity(base.len() + key.len() + 1);
    out.push_str(base);
    out.push('/');
    for c in key.chars() {
        match c {
            '~' => out.push_str("~0"),
            '/' => out.push_str("~1"),
            c => out.push(c),
        }
    }
    out
}

fn at(base: &str, index: usize) -> String {
    format!("{}/{}", base, index)
}

/// `None` is JavaScript's `undefined`.
fn kind_of(v: Option<&Json>) -> &'static str {
    match v {
        None => "a undefined",
        Some(Json::Null) => "null",
        Some(Json::Arr(_)) => "an array",
        Some(Json::Obj(_)) => "an object",
        Some(Json::Num(_)) => "a number",
        Some(Json::Str(_)) => "a string",
        Some(Json::Bool(_)) => "a boolean",
    }
}

/// The member, with `null` read as absent (SPEC.md §1.3).
fn get<'a>(o: &'a Json, key: &str) -> Option<&'a Json> {
    match o.get(key) {
        Some(Json::Null) => None,
        v => v,
    }
}

fn required<'a>(c: &mut Checker, o: &'a Json, key: &str, path: &str, what: &str) -> Option<&'a Json> {
    let v = get(o, key);
    if v.is_none() {
        c.error(ptr(path, key), format!("{} is required", what));
    }
    v
}

fn member<'a>(c: &mut Checker, o: &'a Json, key: &str, path: &str, is_required: bool) -> Option<&'a Json> {
    if is_required {
        required(c, o, key, path, key)
    } else {
        get(o, key)
    }
}

#[derive(Clone, Copy, Default)]
struct StrRule {
    required: bool,
    non_empty: bool,
}

const OPTIONAL: StrRule = StrRule { required: false, non_empty: false };
const REQUIRED: StrRule = StrRule { required: true, non_empty: false };
const REQUIRED_NON_EMPTY: StrRule = StrRule { required: true, non_empty: true };

fn string<'a>(c: &mut Checker, o: &'a Json, key: &str, path: &str, rule: StrRule) -> Option<&'a str> {
    let v = member(c, o, key, path, rule.required)?;
    let text = match v {
        Json::Str(text) => text.as_str(),
        _ => {
            c.error(ptr(path, key), format!("{} must be a string, not {}", key, kind_of(Some(v))));
            return None;
        }
    };
    if rule.non_empty && text.is_empty() {
        c.error(ptr(path, key), format!("{} must not be empty", key));
    }
    Some(text)
}

fn boolean(c: &mut Checker, o: &Json, key: &str, path: &str) -> Option<bool> {
    let v = get(o, key)?;
    match v {
        Json::Bool(b) => Some(*b),
        _ => {
            c.error(ptr(path, key), format!("{} must be true or false, not {}", key, kind_of(Some(v))));
            None
        }
    }
}

#[derive(Clone, Copy, Default)]
struct NumRule {
    required: bool,
    integer: bool,
    /// Value must be greater than this.
    above: Option<f64>,
    min: Option<f64>,
    max: Option<f64>,
}

const ANY: NumRule = NumRule { required: false, integer: false, above: None, min: None, max: None };
/// Length members: positive unless stated.
const POSITIVE: NumRule = NumRule { above: Some(0.0), ..ANY };
const NON_NEGATIVE: NumRule = NumRule { min: Some(0.0), ..ANY };
const REQUIRED_POSITIVE: NumRule = NumRule { required: true, ..POSITIVE };

/// `Number.isInteger` for a finite number.
fn is_integer(v: f64) -> bool {
    math::trunc(v) == v
}

fn num_value(c: &mut Checker, v: &Json, path: &str, label: &str, rule: NumRule) -> Option<f64> {
    let v = match v {
        Json::Num(v) => *v,
        other => {
            c.error(path, format!("{} must be a number, not {}", label, kind_of(Some(other))));
            return None;
        }
    };
    if !v.is_finite() {
        return None; // reported once by the finite-number scan
    }
    let got = || number_to_string(v);
    if rule.integer && !is_integer(v) {
        c.error(path, format!("{} must be an integer (got {})", label, got()));
    }
    if let Some(above) = rule.above {
        if v <= above {
            c.error(path, format!("{} must be greater than {} (got {})", label, number_to_string(above), got()));
        }
    }
    if let Some(min) = rule.min {
        if v < min {
            c.error(path, format!("{} must be at least {} (got {})", label, number_to_string(min), got()));
        }
    }
    if let Some(max) = rule.max {
        if v > max {
            c.error(path, format!("{} must be at most {} (got {})", label, number_to_string(max), got()));
        }
    }
    Some(v)
}

fn num(c: &mut Checker, o: &Json, key: &str, path: &str, rule: NumRule) -> Option<f64> {
    let v = member(c, o, key, path, rule.required)?;
    num_value(c, v, &ptr(path, key), key, rule)
}

fn enum_value<'a>(c: &mut Checker, o: &'a Json, key: &str, path: &str, values: &[&str], is_required: bool) -> Option<&'a str> {
    let v = member(c, o, key, path, is_required)?;
    let text = match v {
        Json::Str(text) => text.as_str(),
        _ => {
            c.error(ptr(path, key), format!("{} must be a string, not {}", key, kind_of(Some(v))));
            return None;
        }
    };
    if !values.contains(&text) {
        c.warn(
            ptr(path, key),
            format!("unknown {} \"{}\" (known: {}); readers that do not know it fall back to their default", key, text, values.join(", ")),
        );
    }
    Some(text)
}

fn obj<'a>(c: &mut Checker, o: &'a Json, key: &str, path: &str, is_required: bool) -> Option<&'a Json> {
    let v = member(c, o, key, path, is_required)?;
    if !v.is_obj() {
        c.error(ptr(path, key), format!("{} must be an object, not {}", key, kind_of(Some(v))));
        return None;
    }
    Some(v)
}

fn arr<'a>(c: &mut Checker, o: &'a Json, key: &str, path: &str, is_required: bool) -> Option<&'a [Json]> {
    let v = member(c, o, key, path, is_required)?;
    match v {
        Json::Arr(items) => Some(items),
        _ => {
            c.error(ptr(path, key), format!("{} must be an array, not {}", key, kind_of(Some(v))));
            None
        }
    }
}

fn number_tuple(c: &mut Checker, v: &Json, path: &str, label: &str, length: usize) -> Option<Vec<f64>> {
    if let Json::Arr(items) = v {
        if items.len() == length {
            let numbers: Vec<f64> = items.iter().filter_map(Json::as_f64).collect();
            if numbers.len() == length {
                return Some(numbers);
            }
        }
    }
    c.error(path, format!("{} must be an array of {} numbers", label, length));
    None
}

fn point(c: &mut Checker, o: &Json, key: &str, path: &str) {
    if let Some(v) = get(o, key) {
        number_tuple(c, v, &ptr(path, key), &format!("{} (a point)", key), 2);
    }
}

fn bounds(c: &mut Checker, o: &Json, key: &str, path: &str) {
    let v = match get(o, key) {
        Some(v) => v,
        None => return,
    };
    if let Some(b) = number_tuple(c, v, &ptr(path, key), &format!("{} (a box [minX, minY, maxX, maxY])", key), 4) {
        if b[0] > b[2] || b[1] > b[3] {
            c.warn(ptr(path, key), format!("{} has min greater than max", key));
        }
    }
}

fn transform(c: &mut Checker, o: &Json, key: &str, path: &str) {
    let v = match get(o, key) {
        Some(v) => v,
        None => return,
    };
    if let Some(m) = number_tuple(c, v, &ptr(path, key), &format!("{} ([a, b, c, d, e, f])", key), 6) {
        if m[0] * m[3] - m[1] * m[2] == 0.0 {
            c.warn(ptr(path, key), format!("{} is degenerate (its determinant is 0)", key));
        }
    }
}

fn is_lower_hex(text: &str, length: usize) -> bool {
    text.len() == length && text.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

/// `/^sha256:[0-9a-f]{64}$/`
fn is_digest(text: &str) -> bool {
    text.strip_prefix("sha256:").is_some_and(|hex| is_lower_hex(hex, 64))
}

/// `/^#[0-9A-Fa-f]{6}$/`
fn is_color(text: &str) -> bool {
    text.strip_prefix('#').is_some_and(|hex| hex.len() == 6 && hex.bytes().all(|b| b.is_ascii_hexdigit()))
}

/// `/[\u0000-\u001f\u007f-\u009f]/`
fn has_control(text: &str) -> bool {
    text.chars().any(|c| c <= '\u{1f}' || ('\u{7f}'..='\u{9f}').contains(&c))
}

fn digest<'a>(c: &mut Checker, o: &'a Json, key: &str, path: &str) -> Option<&'a str> {
    let v = string(c, o, key, path, OPTIONAL)?;
    if !is_digest(v) {
        c.error(ptr(path, key), format!("{} must be \"sha256:\" followed by 64 lowercase hex digits", key));
    }
    Some(v)
}

// ── Dates ────────────────────────────────────────────────────────────

/// `Date.parse(text)` for text of the shape
/// `/^\d{4}-\d{2}-\d{2}[Tt]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:[Zz]|[+-]\d{2}:\d{2})$/`:
/// milliseconds since 1970-01-01 UTC, or NaN where V8 says the date is not
/// one. `None` for text of any other shape.
///
/// As V8 reads it: a month of 1 to 12 and a day of 1 to 31 (the 31st of a
/// short month runs into the next); hour 24 only as 24:00:00 with a fraction
/// of zero; a fraction cut (not rounded) to milliseconds, from its first nine
/// digits after any leading zeros, so `.0123456789` is 123 ms.
fn rfc3339_time(text: &str) -> Option<f64> {
    let b = text.as_bytes();
    let digits_at = |from: usize, count: usize| -> Option<u32> {
        let slice = b.get(from..from + count)?;
        let mut v = 0u32;
        for d in slice {
            if !d.is_ascii_digit() {
                return None;
            }
            v = v * 10 + (d - b'0') as u32;
        }
        Some(v)
    };
    let is = |at: usize, options: &[u8]| b.get(at).is_some_and(|c| options.contains(c));
    let year = digits_at(0, 4)?;
    let month = digits_at(5, 2)?;
    let day = digits_at(8, 2)?;
    let hour = digits_at(11, 2)?;
    let minute = digits_at(14, 2)?;
    let second = digits_at(17, 2)?;
    if !(is(4, b"-") && is(7, b"-") && is(10, b"Tt") && is(13, b":") && is(16, b":")) {
        return None;
    }
    let mut p = 19;
    // The fraction: V8's number token is the first nine digits after leading
    // zeros, and its length the count of all of them.
    let mut fraction: Option<(u32, usize)> = None;
    if is(p, b".") {
        let from = p + 1;
        let mut q = from;
        let mut value = 0u32;
        let mut significant = 0;
        let mut leading = true;
        while let Some(d) = b.get(q).filter(|d| d.is_ascii_digit()) {
            if !(leading && *d == b'0') {
                leading = false;
                if significant < 9 {
                    value = value * 10 + (d - b'0') as u32;
                }
                significant += 1;
            }
            q += 1;
        }
        if q == from {
            return None;
        }
        fraction = Some((value, q - from));
        p = q;
    }
    let offset_minutes: Option<i64>;
    if is(p, b"Zz") {
        offset_minutes = Some(0);
        p += 1;
    } else if is(p, b"+-") {
        let sign: i64 = if b[p] == b'+' { 1 } else { -1 };
        let hh = digits_at(p + 1, 2)?;
        if !is(p + 3, b":") {
            return None;
        }
        let mm = digits_at(p + 4, 2)?;
        offset_minutes = if hh <= 23 && mm <= 59 { Some(sign * (hh as i64 * 60 + mm as i64)) } else { None };
        p += 6;
    } else {
        return None;
    }
    if p != b.len() {
        return None;
    }

    // The shape is right; from here V8 either has a date or NaN.
    let milliseconds = match fraction {
        None => 0,
        Some((value, 1)) => value * 100,
        Some((value, 2)) => value * 10,
        Some((value, 3)) => value,
        Some((value, length)) => value / 10u32.pow(length.min(9) as u32 - 3),
    };
    let fraction_is_zero = match fraction {
        None => true,
        Some((value, _)) => value == 0,
    };
    let valid = (1..=12).contains(&month)
        && (1..=31).contains(&day)
        && (hour <= 23 || (hour == 24 && minute == 0 && second == 0 && fraction_is_zero))
        && minute <= 59
        && second <= 59;
    let offset_minutes = match (valid, offset_minutes) {
        (true, Some(offset)) => offset,
        _ => return Some(f64::NAN),
    };
    // Days from 1970-01-01 to the first of the month (proleptic Gregorian).
    let y = year as i64 - if month <= 2 { 1 } else { 0 };
    let era = y.div_euclid(400);
    let yoe = y.rem_euclid(400);
    let mp = (month as i64 + 9) % 12;
    let doy = (153 * mp + 2) / 5;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146097 + doe - 719468 + (day as i64 - 1);
    let ms = ((days * 24 + hour as i64) * 60 + minute as i64 - offset_minutes) * 60_000 + second as i64 * 1000 + milliseconds as i64;
    Some(ms as f64)
}

fn date_time<'a>(c: &mut Checker, o: &'a Json, key: &str, path: &str) -> Option<&'a str> {
    let v = string(c, o, key, path, OPTIONAL)?;
    if !rfc3339_time(v).is_some_and(f64::is_finite) {
        c.error(ptr(path, key), format!("{} must be an RFC 3339 date-time, e.g. \"2026-11-04T18:30:00Z\"", key));
    }
    Some(v)
}

fn extensions(c: &mut Checker, o: &Json, path: &str) {
    let ext = match obj(c, o, "extensions", path, false) {
        Some(ext) => ext,
        None => return,
    };
    for (ns, _) in ext.as_obj().unwrap_or(&[]) {
        if !is_valid_namespace(ns) {
            c.error(
                ptr(&ptr(path, "extensions"), ns),
                format!("\"{}\" is not a valid namespace (lower-case letters, digits and hyphens in dot-separated segments)", ns),
            );
        }
    }
}

/// A string map that remembers the order its keys were first set in (a JavaScript `Map`).
#[derive(Default)]
struct Scope {
    order: Vec<String>,
    values: BTreeMap<String, String>,
}

impl Scope {
    fn get(&self, key: &str) -> Option<&String> {
        self.values.get(key)
    }
    fn has(&self, key: &str) -> bool {
        self.values.contains_key(key)
    }
    fn set(&mut self, key: &str, value: String) {
        if self.values.insert(String::from(key), value).is_none() {
            self.order.push(String::from(key));
        }
    }
    fn into_keys(self) -> BTreeSet<String> {
        self.values.into_keys().collect()
    }
}

/// An id (SPEC.md §4.5), unique in `scope` when given.
fn id<'a>(c: &mut Checker, o: &'a Json, path: &str, what: &str, scope: Option<&mut Scope>) -> Option<&'a str> {
    let v = required(c, o, "id", path, &format!("{} id", what))?;
    let p = ptr(path, "id");
    let v = match v {
        Json::Str(v) => v.as_str(),
        _ => {
            c.error(p, format!("{} id must be a string, not {}", what, kind_of(Some(v))));
            return None;
        }
    };
    let length = v.chars().count();
    if length == 0 {
        c.error(p.clone(), format!("{} id must not be empty", what));
    } else if length > 128 {
        c.error(p.clone(), format!("{} id must be at most 128 characters (it has {})", what, length));
    }
    if has_control(v) {
        c.error(p.clone(), format!("{} id must not contain control characters", what));
    }
    if let Some(scope) = scope {
        match scope.get(v) {
            Some(first) => {
                let message = format!("duplicate {} id \"{}\" (first used at {})", what, v, first);
                c.error(p, message);
            }
            None => scope.set(v, p),
        }
    }
    Some(v)
}

/// Report every non-finite number under `root` (in-memory documents can hold NaN or Infinity).
fn scan_finite(c: &mut Checker, root: &Json, base: &str) {
    let mut stack: Vec<(&Json, String)> = alloc::vec![(root, String::from(base))];
    let mut reported = 0usize;
    let mut check = |c: &mut Checker, n: f64, path: &dyn Fn() -> String| {
        if !n.is_finite() {
            if reported < 50 {
                c.error(path(), format!("{} is not a finite number; numbers must be finite", number_to_string(n)));
            }
            reported += 1;
        }
    };
    while let Some((value, path)) = stack.pop() {
        match value {
            Json::Arr(items) => {
                for (i, item) in items.iter().enumerate() {
                    match item {
                        Json::Num(n) => check(c, *n, &|| at(&path, i)),
                        Json::Arr(_) | Json::Obj(_) => stack.push((item, at(&path, i))),
                        _ => {}
                    }
                }
            }
            Json::Obj(members) => {
                for (key, item) in members {
                    match item {
                        Json::Num(n) => check(c, *n, &|| ptr(&path, key)),
                        Json::Arr(_) | Json::Obj(_) => stack.push((item, ptr(&path, key))),
                        _ => {}
                    }
                }
            }
            _ => {}
        }
    }
    if reported > 50 {
        c.error(base, format!("{} more non-finite numbers", reported - 50));
    }
}

// ── Path data ────────────────────────────────────────────────────────

/// For each subpath, whether it is closed.
type Subpaths = Vec<bool>;

fn path_data(c: &mut Checker, o: &Json, key: &str, path: &str, is_required: bool) -> Option<Subpaths> {
    let v = member(c, o, key, path, is_required)?;
    path_value(c, v, &ptr(path, key), key)
}

fn path_value(c: &mut Checker, v: &Json, path: &str, label: &str) -> Option<Subpaths> {
    let text = match v {
        Json::Str(text) => text,
        _ => {
            c.error(path, format!("{} must be path data (a string), not {}", label, kind_of(Some(v))));
            return None;
        }
    };
    let commands = match parse_path_data(text) {
        Ok(commands) => commands,
        Err(e) => {
            c.error(path, format!("{} is not valid OEF path data: {}", label, e.message));
            return None;
        }
    };
    let mut subpaths: Subpaths = Vec::new();
    for command in &commands {
        match command {
            PathCommand::M { .. } => subpaths.push(false),
            PathCommand::Z => {
                if let Some(last) = subpaths.last_mut() {
                    *last = true;
                }
            }
            _ => {}
        }
    }
    Some(subpaths)
}

fn require_closed(c: &mut Checker, subpaths: Option<Subpaths>, path: String, label: &str) {
    let subpaths = match subpaths {
        Some(subpaths) => subpaths,
        None => return,
    };
    let open: Vec<String> = subpaths.iter().enumerate().filter(|(_, closed)| !**closed).map(|(i, _)| format!("{}", i)).collect();
    if !open.is_empty() {
        c.warn(
            path,
            format!("{} should use closed subpaths (ending in Z); subpath {} {} open", label, open.join(", "), if open.len() == 1 { "is" } else { "are" }),
        );
    }
}

/// "one open path": not exactly one subpath, or a closed one.
fn not_one_open_path(subpaths: &Subpaths) -> bool {
    subpaths.len() != 1 || subpaths[0]
}

// ── Stitch programs (SPEC.md §5) ─────────────────────────────────────

#[derive(Clone, Copy)]
struct Refs<'a> {
    /// Thread ids (design) or colour layer ids (font).
    threads: &'a BTreeSet<String>,
    /// How to name them in messages.
    word: &'static str,
    /// `machine.maxStitchLength`, for the SHOULD check.
    max_stitch_length: Option<f64>,
}

const APPLIQUE_ROLES: [&str; 3] = ["placement", "tackdown", "cover"];

/// What a program is to its owner.
#[derive(Clone, Copy)]
enum Role<'a> {
    /// The source of truth (a `stitches` object or stitch glyph), not a cache.
    Source,
    /// A cache of an object.
    ObjectCache(&'a Json),
    /// A cache of a whole design.
    DesignCache(&'a Json),
}

/// `Math.hypot(a, b)` as V8 computes it.
fn hypot(a: f64, b: f64) -> f64 {
    let (a, b) = (math::abs(a), math::abs(b));
    if a == f64::INFINITY || b == f64::INFINITY {
        return f64::INFINITY;
    }
    if a.is_nan() || b.is_nan() {
        return f64::NAN;
    }
    let max = if b > a { b } else { a };
    if max == 0.0 {
        return 0.0;
    }
    // Kahan summation of the squares, scaled by the larger.
    let mut sum = 0.0f64;
    let mut compensation = 0.0f64;
    for v in [a, b] {
        let n = v / max;
        let summand = n * n - compensation;
        let preliminary = sum + summand;
        compensation = (preliminary - sum) - summand;
        sum = preliminary;
    }
    math::sqrt(sum) * max
}

/// Whether any object in the list (at any depth) has a packed program. A
/// digest is over the expanded program (SPEC.md §5.5), so it cannot be
/// computed from such a document until it is expanded.
fn contains_packed(list: Option<&Json>) -> bool {
    match list {
        Some(Json::Arr(items)) => items.iter().any(|o| {
            o.is_obj() && (matches!(o.get("stitches"), Some(stitches @ Json::Obj(_)) if get(stitches, "packed").is_some()) || contains_packed(o.get("children")))
        }),
        _ => false,
    }
}

/// The owner's current digest, for the staleness check.
fn owner_digest(c: &mut Checker, role: Role<'_>) -> Option<String> {
    match role {
        Role::Source => None,
        Role::ObjectCache(o) => {
            if contains_packed(o.get("children")) {
                None
            } else {
                object_digest(o).ok()
            }
        }
        Role::DesignCache(doc) => match doc.get("objects") {
            Some(objects @ Json::Arr(items)) if !contains_packed(Some(objects)) => {
                // See the module comment.
                if items.iter().any(|o| matches!(o, Json::Str(text) if text.chars().any(|ch| ch.len_utf16() > 1))) {
                    c.exact = false;
                }
                design_digest(doc).ok()
            }
            _ => None,
        },
    }
}

fn program(c: &mut Checker, v: &Json, path: &str, refs: Refs<'_>, role: Role<'_>) {
    if !v.is_obj() {
        c.error(path, format!("a stitch program must be an object, not {}", kind_of(Some(v))));
        return;
    }
    if let Some(generator) = obj(c, v, "generator", path, false) {
        let gp = ptr(path, "generator");
        string(c, generator, "name", &gp, REQUIRED_NON_EMPTY);
        string(c, generator, "version", &gp, OPTIONAL);
    }
    let source = digest(c, v, "sourceDigest", path);
    match (role, source) {
        (Role::Source, Some(_)) => {
            c.warn(ptr(path, "sourceDigest"), "this program is the source of truth, not a cache, and should not carry sourceDigest");
        }
        (Role::Source, None) => {}
        (_, None) => c.warn(path, "a cache should carry sourceDigest, so readers can tell when it is stale (SPEC.md §5.4)"),
        (_, Some(source)) => {
            if is_digest(source) {
                if let Some(current) = owner_digest(c, role) {
                    if current != source {
                        c.warn(ptr(path, "sourceDigest"), "the cache is stale: sourceDigest does not match its owner; regenerate or remove it");
                    }
                }
            }
        }
    }
    extensions(c, v, path);

    // A packed program (SPEC.md §5.5), as found in a package's JSON before it is expanded.
    if get(v, "packed").is_some() {
        if get(v, "ops").is_some() {
            c.error(path, "a program has ops or packed, not both");
        }
        if let Some(reference) = obj(c, v, "packed", path, false) {
            let rp = ptr(path, "packed");
            let size = NumRule { required: true, integer: true, min: Some(0.0), max: Some(4294967295.0), ..ANY };
            string(c, reference, "part", &rp, REQUIRED_NON_EMPTY);
            num(c, reference, "offset", &rp, size);
            num(c, reference, "length", &rp, size);
        }
        if get(v, "ops").is_none() {
            return;
        }
    }

    let ops = match arr(c, v, "ops", path, true) {
        Some(ops) => ops,
        None => return,
    };
    let ops_path = ptr(path, "ops");
    // Unknown ops by name, in the order first met: where, and how often.
    let mut unknown: Vec<(&str, String, usize)> = Vec::new();
    let mut unknown_at: BTreeMap<&str, usize> = BTreeMap::new();
    let mut cx: Option<&Json> = None;
    let mut cy: Option<&Json> = None;
    let mut long_reported = false;
    let max = refs.max_stitch_length;
    for (i, op) in ops.iter().enumerate() {
        let p = at(&ops_path, i);
        if !op.is_obj() {
            c.error(p, format!("an op must be an object, not {}", kind_of(Some(op))));
            continue;
        }
        let name = match op.get("op") {
            Some(Json::Str(name)) => name.as_str(),
            _ => {
                c.error(ptr(&p, "op"), "op is required and must be a string");
                continue;
            }
        };
        match name {
            "color" => {
                if let Some(thread) = string(c, op, "thread", &p, REQUIRED) {
                    if !refs.threads.contains(thread) {
                        c.error(ptr(&p, "thread"), format!("{} \"{}\" is not defined", refs.word, thread));
                    }
                }
            }
            "stitch" | "jump" | "sequin" => {
                let xy_path = ptr(&p, "xy");
                let xy = match op.get("xy") {
                    Some(Json::Arr(xy)) => xy,
                    other => {
                        c.error(
                            xy_path,
                            match other {
                                None | Some(Json::Null) => String::from("xy is required"),
                                _ => format!("xy must be an array of numbers, not {}", kind_of(other)),
                            },
                        );
                        continue;
                    }
                };
                if xy.len() < 2 || xy.len() % 2 != 0 {
                    c.error(xy_path.clone(), format!("xy must have an even number of entries, at least two (it has {})", xy.len()));
                }
                if let Some((k, entry)) = xy.iter().enumerate().find(|(_, entry)| !matches!(entry, Json::Num(_))) {
                    c.error(at(&xy_path, k), format!("xy entries must be numbers, not {}", kind_of(Some(entry))));
                }
                for (pair_index, pair) in xy.chunks_exact(2).enumerate() {
                    let (x, y) = (&pair[0], &pair[1]);
                    if let (true, Some(max), false, Some(px), Some(py)) = (name == "stitch", max, long_reported, cx, cy) {
                        // Entries that are not numbers are subtracted as JavaScript subtracts them.
                        if hypot(to_number(Some(x)) - to_number(Some(px)), to_number(Some(y)) - to_number(Some(py))) > max {
                            c.warn(
                                at(&xy_path, pair_index * 2),
                                format!("stitch is longer than machine.maxStitchLength ({}); writers should not write such stitches", number_to_string(max)),
                            );
                            long_reported = true;
                        }
                    }
                    cx = Some(x);
                    cy = Some(y);
                }
                if name == "sequin" {
                    num(c, op, "size", &p, POSITIVE);
                }
                if name == "stitch" {
                    match op.get("applique") {
                        None => {}
                        Some(Json::Str(role)) => {
                            if !APPLIQUE_ROLES.contains(&role.as_str()) {
                                c.warn(
                                    ptr(&p, "applique"),
                                    format!(
                                        "unknown applique \"{}\" (known: {}); readers that do not know it treat the run as ordinary thread",
                                        role,
                                        APPLIQUE_ROLES.join(", ")
                                    ),
                                );
                            }
                        }
                        other => c.error(ptr(&p, "applique"), format!("applique must be a string, not {}", kind_of(other))),
                    }
                }
            }
            "trim" => {}
            "stop" => {
                string(c, op, "reason", &p, OPTIONAL);
                string(c, op, "message", &p, OPTIONAL);
            }
            _ => match unknown_at.get(name) {
                Some(index) => unknown[*index].2 += 1,
                None => {
                    unknown_at.insert(name, unknown.len());
                    unknown.push((name, p, 1));
                }
            },
        }
    }
    for (name, p, count) in unknown {
        let times = if count > 1 { format!(" ({} times)", count) } else { String::new() };
        c.warn(p, format!("unknown op \"{}\"{}; readers skip it, so the stitches may not sew as intended", name, times));
    }
}

// ── Shared parameters (SPEC.md §6.2) ─────────────────────────────────

fn underlay_list(c: &mut Checker, o: &Json, key: &str, path: &str) {
    let list = match arr(c, o, key, path, false) {
        Some(list) => list,
        None => return,
    };
    for (i, u) in list.iter().enumerate() {
        let p = at(&ptr(path, key), i);
        if !u.is_obj() {
            c.error(p, format!("an underlay must be an object, not {}", kind_of(Some(u))));
            continue;
        }
        enum_value(c, u, "type", &p, &["center", "edge", "zigzag", "tatami"], true);
        num(c, u, "inset", &p, ANY);
        num(c, u, "spacing", &p, POSITIVE);
        num(c, u, "stitchLength", &p, POSITIVE);
        num(c, u, "angle", &p, ANY);
    }
}

fn compensation(c: &mut Checker, o: &Json, key: &str, path: &str) {
    let comp = match obj(c, o, key, path, false) {
        Some(comp) => comp,
        None => return,
    };
    let p = ptr(path, key);
    num(c, comp, "absolute", &p, ANY);
    num(c, comp, "percent", &p, ANY);
    for side in ["left", "right"] {
        if let Some(s) = obj(c, comp, side, &p, false) {
            let sp = ptr(&p, side);
            num(c, s, "absolute", &sp, ANY);
            num(c, s, "percent", &sp, ANY);
        }
    }
}

fn tie(c: &mut Checker, o: &Json, key: &str, path: &str) {
    let t = match obj(c, o, key, path, false) {
        Some(t) => t,
        None => return,
    };
    let p = ptr(path, key);
    enum_value(c, t, "type", &p, &["none", "lock", "backtack"], true);
    num(c, t, "length", &p, POSITIVE);
    num(c, t, "count", &p, NumRule { integer: true, min: Some(0.0), ..ANY });
}

fn motif(c: &mut Checker, o: &Json, key: &str, path: &str) {
    let m = match obj(c, o, key, path, false) {
        Some(m) => m,
        None => return,
    };
    let p = ptr(path, key);
    path_data(c, m, "path", &p, true);
    num(c, m, "width", &p, REQUIRED_POSITIVE);
    num(c, m, "height", &p, REQUIRED_POSITIVE);
    num(c, m, "gap", &p, NON_NEGATIVE);
}

fn run_params(c: &mut Checker, params: &Json, path: &str) {
    let style = enum_value(c, params, "style", path, &["running", "bean", "manual", "motif"], false);
    num(c, params, "stitchLength", path, POSITIVE);
    if let Some(repeats) = num(c, params, "repeats", path, NumRule { integer: true, min: Some(1.0), ..ANY }) {
        if is_integer(repeats) && repeats >= 1.0 && repeats % 2.0 == 0.0 {
            c.error(ptr(path, "repeats"), format!("repeats must be odd (got {})", number_to_string(repeats)));
        }
    }
    motif(c, params, "motif", path);
    if style == Some("motif") && get(params, "motif").is_none() {
        c.warn(path, "style \"motif\" needs params.motif");
    }
}

fn satin_params(c: &mut Checker, params: &Json, path: &str) {
    num(c, params, "spacing", path, POSITIVE);
    if let Some(split) = obj(c, params, "split", path, false) {
        let sp = ptr(path, "split");
        num(c, split, "maxLength", &sp, REQUIRED_POSITIVE);
        enum_value(c, split, "mode", &sp, &["staggered", "random"], false);
    }
    boolean(c, params, "shortStitching", path);
}

fn fill_params(c: &mut Checker, params: &Json, path: &str) {
    let pattern = enum_value(c, params, "pattern", path, &["tatami", "contour", "spiral", "radial", "stipple", "motif"], false);
    num(c, params, "angle", path, ANY);
    num(c, params, "spacing", path, POSITIVE);
    num(c, params, "stitchLength", path, POSITIVE);
    num(c, params, "rowOffset", path, NumRule { min: Some(0.0), max: Some(1.0), ..ANY });
    num(c, params, "minStitchLength", path, NON_NEGATIVE);
    if let Some(gradient) = obj(c, params, "gradient", path, false) {
        let gp = ptr(path, "gradient");
        num(c, gradient, "from", &gp, REQUIRED_POSITIVE);
        num(c, gradient, "to", &gp, REQUIRED_POSITIVE);
        num(c, gradient, "angle", &gp, ANY);
    }
    motif(c, params, "motif", path);
    if pattern == Some("motif") && get(params, "motif").is_none() {
        c.warn(path, "pattern \"motif\" needs params.motif");
    }
}

fn applique_params(c: &mut Checker, params: &Json, path: &str) {
    for key in ["placement", "tackDown", "cover"] {
        let v = match get(params, key) {
            None | Some(Json::Bool(false)) => continue,
            Some(v) => v,
        };
        let p = ptr(path, key);
        if !v.is_obj() {
            c.error(p, format!("{} must be an object, or false to leave the stage out", key));
            continue;
        }
        match key {
            "placement" => {
                num(c, v, "stitchLength", &p, POSITIVE);
            }
            "tackDown" => {
                enum_value(c, v, "style", &p, &["running", "zigzag", "e-stitch"], false);
                num(c, v, "width", &p, POSITIVE);
                num(c, v, "spacing", &p, POSITIVE);
                num(c, v, "inset", &p, ANY);
            }
            _ => {
                enum_value(c, v, "style", &p, &["satin", "e-stitch", "bean"], false);
                num(c, v, "width", &p, POSITIVE);
                num(c, v, "spacing", &p, POSITIVE);
            }
        }
    }
    enum_value(c, params, "stops", path, &["placement", "none"], false);
}

/// `defaults` (SPEC.md §6.9).
fn defaults(c: &mut Checker, o: &Json, key: &str, path: &str) {
    let d = match obj(c, o, key, path, false) {
        Some(d) => d,
        None => return,
    };
    let p = ptr(path, key);
    if let Some(run) = obj(c, d, "run", &p, false) {
        run_params(c, run, &ptr(&p, "run"));
    }
    if let Some(satin) = obj(c, d, "satin", &p, false) {
        let sp = ptr(&p, "satin");
        satin_params(c, satin, &sp);
        underlay_list(c, satin, "underlay", &sp);
        compensation(c, satin, "compensation", &sp);
    }
    if let Some(fill) = obj(c, d, "fill", &p, false) {
        let fp = ptr(&p, "fill");
        fill_params(c, fill, &fp);
        underlay_list(c, fill, "underlay", &fp);
        compensation(c, fill, "compensation", &fp);
    }
    if let Some(applique) = obj(c, d, "applique", &p, false) {
        applique_params(c, applique, &ptr(&p, "applique"));
    }
    tie(c, d, "tieIn", &p);
    tie(c, d, "tieOut", &p);
}

// ── Objects (SPEC.md §6) ─────────────────────────────────────────────

const OBJECT_TYPES: [&str; 7] = ["run", "satin", "fill", "applique", "lettering", "stitches", "group"];
const NEEDS_THREAD: [&str; 4] = ["run", "satin", "fill", "applique"];

#[derive(Clone, Copy)]
struct ObjectScope<'a> {
    refs: Refs<'a>,
    /// Design thread ids, for lettering `layerThreads` and `letters` (absent in a font).
    design_threads: Option<&'a BTreeSet<String>>,
    /// Inside a group: such objects must not carry caches (SPEC.md §5.4).
    nested: bool,
}

/// `ids`: object ids seen in this scope (a design, or one glyph).
fn object_list(c: &mut Checker, list: &[Json], path: &str, scope: ObjectScope<'_>, ids: &mut Scope) {
    for (i, o) in list.iter().enumerate() {
        object(c, o, &at(path, i), scope, ids);
    }
}

fn object(c: &mut Checker, o: &Json, path: &str, scope: ObjectScope<'_>, ids: &mut Scope) {
    if !o.is_obj() {
        c.error(path, format!("an object must be a JSON object, not {}", kind_of(Some(o))));
        return;
    }
    id(c, o, path, "object", Some(ids));
    let object_type = string(c, o, "type", path, REQUIRED);
    string(c, o, "name", path, OPTIONAL);
    let thread = string(c, o, "thread", path, OPTIONAL);
    if let Some(thread) = thread {
        if !scope.refs.threads.contains(thread) {
            c.error(ptr(path, "thread"), format!("{} \"{}\" is not defined", scope.refs.word, thread));
        }
    }
    if let (None, Some(object_type)) = (thread, object_type) {
        if NEEDS_THREAD.contains(&object_type) && get(o, "thread").is_none() {
            c.error(ptr(path, "thread"), format!("thread is required for a {} object", object_type));
        }
    }
    for flag in ["hidden", "locked", "trimAfter", "stopBefore"] {
        boolean(c, o, flag, path);
    }
    transform(c, o, "transform", path);
    point(c, o, "entry", path);
    point(c, o, "exit", path);
    tie(c, o, "tieIn", path);
    tie(c, o, "tieOut", path);
    underlay_list(c, o, "underlay", path);
    compensation(c, o, "compensation", path);
    let params = obj(c, o, "params", path, false);
    extensions(c, o, path);

    let stitches = get(o, "stitches");
    if object_type == Some("stitches") {
        match stitches {
            None => c.error(ptr(path, "stitches"), "a stitches object requires its stitches program"),
            Some(stitches) => program(c, stitches, &ptr(path, "stitches"), scope.refs, Role::Source),
        }
    } else if let Some(stitches) = stitches {
        if scope.nested {
            c.error(
                ptr(path, "stitches"),
                "an object nested in a group must not carry cached stitches (SPEC.md §5.4); put the cache on the top-level group",
            );
        }
        program(c, stitches, &ptr(path, "stitches"), scope.refs, Role::ObjectCache(o));
    }

    let pp = ptr(path, "params");
    match object_type {
        None => {}
        Some("run") => {
            path_data(c, o, "path", path, true);
            if let Some(params) = params {
                run_params(c, params, &pp);
            }
        }
        Some("satin") => {
            satin(c, o, path);
            if let Some(params) = params {
                satin_params(c, params, &pp);
            }
        }
        Some("fill") => {
            let shape = path_data(c, o, "shape", path, true);
            require_closed(c, shape, ptr(path, "shape"), "a fill shape");
            enum_value(c, o, "fillRule", path, &["evenodd", "nonzero"], false);
            if let Some(params) = params {
                fill_params(c, params, &pp);
            }
        }
        Some("applique") => {
            let shape = path_data(c, o, "shape", path, true);
            require_closed(c, shape, ptr(path, "shape"), "an appliqué shape");
            if let Some(params) = params {
                applique_params(c, params, &pp);
            }
        }
        Some("lettering") => lettering(c, o, path, scope),
        Some("stitches") => {}
        Some("group") => {
            if thread.is_some() {
                c.warn(ptr(path, "thread"), "a group has no thread of its own; set the thread on its children");
            }
            if let Some(children) = arr(c, o, "children", path, true) {
                object_list(c, children, &ptr(path, "children"), ObjectScope { nested: true, ..scope }, ids);
            }
        }
        Some(other) if !OBJECT_TYPES.contains(&other) => {
            c.warn(ptr(path, "type"), format!("unknown object type \"{}\"; readers sew its cached stitches or skip it, and editors keep it", other));
        }
        Some(_) => {}
    }
}

fn satin(c: &mut Checker, o: &Json, path: &str) {
    let rails = get(o, "rails");
    let centerline = get(o, "centerline");
    if let Some(rails) = rails {
        let p = ptr(path, "rails");
        match rails {
            Json::Arr(list) if list.len() == 2 => {
                for (i, rail) in list.iter().enumerate() {
                    let rp = at(&p, i);
                    if let Some(sub) = path_value(c, rail, &rp, &format!("rail {}", i)) {
                        if not_one_open_path(&sub) {
                            c.warn(rp, format!("rail {} should be one open path", i));
                        }
                    }
                }
            }
            _ => c.error(p, "rails must be an array of exactly two paths"),
        }
        if let Some(rungs) = arr(c, o, "rungs", path, false) {
            let rungs_path = ptr(path, "rungs");
            for (i, r) in rungs.iter().enumerate() {
                number_tuple(c, r, &at(&rungs_path, i), "a rung ([x1, y1, x2, y2])", 4);
            }
        }
    } else if get(o, "rungs").is_some() {
        c.warn(ptr(path, "rungs"), "rungs only apply to a satin with rails");
    }
    if let Some(centerline) = centerline {
        let cp = ptr(path, "centerline");
        if let Some(sub) = path_value(c, centerline, &cp, "centerline") {
            if not_one_open_path(&sub) {
                c.warn(cp, "centerline should be one open path");
            }
        }
        num(c, o, "width", path, REQUIRED_POSITIVE);
    }
    if rails.is_none() && centerline.is_none() {
        c.error(path, "a satin needs either rails (two paths) or a centerline and width");
    } else if rails.is_some() && centerline.is_some() {
        c.warn(path, "a satin should have rails or a centerline, not both");
    }
}

fn lettering(c: &mut Checker, o: &Json, path: &str, scope: ObjectScope<'_>) {
    let text = string(c, o, "text", path, REQUIRED);
    if let Some(font) = obj(c, o, "font", path, true) {
        let fp = ptr(path, "font");
        string(c, font, "family", &fp, REQUIRED_NON_EMPTY);
        string(c, font, "style", &fp, OPTIONAL);
        string(c, font, "uri", &fp, OPTIONAL);
        digest(c, font, "digest", &fp);
    }
    num(c, o, "size", path, REQUIRED_POSITIVE);
    if let Some(layout) = obj(c, o, "layout", path, false) {
        let lp = ptr(path, "layout");
        let kind = enum_value(c, layout, "kind", &lp, &["line", "arc", "path"], false);
        enum_value(c, layout, "align", &lp, &["start", "center", "end"], false);
        point(c, layout, "origin", &lp);
        num(c, layout, "angle", &lp, ANY);
        let radius = num(c, layout, "radius", &lp, ANY);
        if kind == Some("arc") && radius == Some(0.0) {
            c.error(ptr(&lp, "radius"), "an arc radius must not be 0");
        }
        if kind == Some("arc") && get(layout, "radius").is_none() {
            c.error(ptr(&lp, "radius"), "radius is required for an arc layout");
        }
        path_data(c, layout, "path", &lp, kind == Some("path"));
        for k in ["letterSpacing", "wordSpacing", "lineSpacing"] {
            num(c, layout, k, &lp, ANY);
        }
        boolean(c, layout, "kerning", &lp);
    }
    let threads = scope.design_threads.unwrap_or(scope.refs.threads);
    if let Some(letters) = arr(c, o, "letters", path, false) {
        // Code points; no limit when there is no text.
        let count = text.map(|t| t.chars().count());
        let letters_path = ptr(path, "letters");
        for (i, l) in letters.iter().enumerate() {
            let p = at(&letters_path, i);
            if !l.is_obj() {
                c.error(p, format!("a letter override must be an object, not {}", kind_of(Some(l))));
                continue;
            }
            let index = num(c, l, "index", &p, NumRule { required: true, integer: true, min: Some(0.0), ..ANY });
            if let (Some(index), Some(count)) = (index, count) {
                if index >= count as f64 {
                    c.warn(ptr(&p, "index"), format!("index {} is past the end of the text ({} code points)", number_to_string(index), count));
                }
            }
            point(c, l, "offset", &p);
            num(c, l, "rotate", &p, ANY);
            num(c, l, "scale", &p, POSITIVE);
            if let Some(t) = string(c, l, "thread", &p, OPTIONAL) {
                if !threads.contains(t) {
                    c.error(ptr(&p, "thread"), format!("{} \"{}\" is not defined", scope.refs.word, t));
                }
            }
        }
    }
    if let Some(layer_threads) = obj(c, o, "layerThreads", path, false) {
        let base = ptr(path, "layerThreads");
        for (layer, t) in layer_threads.as_obj().unwrap_or(&[]) {
            let p = ptr(&base, layer);
            match t {
                Json::Str(t) => {
                    if !threads.contains(t.as_str()) {
                        c.error(p, format!("{} \"{}\" is not defined", scope.refs.word, t));
                    }
                }
                _ => c.error(p, format!("layerThreads values must be thread ids, not {}", kind_of(Some(t)))),
            }
        }
    }
    defaults(c, o, "defaults", path);
    if get(o, "stitches").is_none() {
        c.warn(path, "a lettering object should carry cached stitches: a reader may not have the font");
    }
}

// ── Threads (SPEC.md §4.6) ───────────────────────────────────────────

fn thread_list(c: &mut Checker, list: &[Json], path: &str, word: &str) -> BTreeSet<String> {
    let mut scope = Scope::default();
    for (i, t) in list.iter().enumerate() {
        let p = at(path, i);
        if !t.is_obj() {
            c.error(p, format!("a {} must be an object, not {}", word, kind_of(Some(t))));
            continue;
        }
        id(c, t, &p, word, Some(&mut scope));
        if let Some(color) = string(c, t, "color", &p, REQUIRED) {
            if !is_color(color) {
                c.error(ptr(&p, "color"), format!("color must be \"#RRGGBB\" (got \"{}\")", color));
            }
        }
        for k in ["name", "brand", "line", "code", "material"] {
            string(c, t, k, &p, OPTIONAL);
        }
        num(c, t, "weight", &p, POSITIVE);
        num(c, t, "needle", &p, NumRule { integer: true, min: Some(1.0), ..ANY });
        extensions(c, t, &p);
    }
    scope.into_keys()
}

// ── Design documents (SPEC.md §8) ────────────────────────────────────

fn design_document(c: &mut Checker, doc: Option<&Json>) {
    let doc = match doc {
        Some(doc @ Json::Obj(_)) => doc,
        _ => {
            c.error("", format!("design.json must hold a JSON object, not {}", kind_of(doc)));
            return;
        }
    };
    scan_finite(c, doc, "");
    num(c, doc, "unitsPerMm", "", REQUIRED_POSITIVE);
    let threads = match arr(c, doc, "threads", "", true) {
        Some(list) => thread_list(c, list, "/threads", "thread"),
        None => BTreeSet::new(),
    };

    if let Some(hoop) = obj(c, doc, "hoop", "", false) {
        num(c, hoop, "width", "/hoop", REQUIRED_POSITIVE);
        num(c, hoop, "height", "/hoop", REQUIRED_POSITIVE);
        string(c, hoop, "id", "/hoop", OPTIONAL);
        string(c, hoop, "name", "/hoop", OPTIONAL);
        enum_value(c, hoop, "shape", "/hoop", &["rectangle", "oval", "circle", "other"], false);
        num(c, hoop, "rotation", "/hoop", ANY);
    }
    bounds(c, doc, "bounds", "");
    if let Some(fabric) = obj(c, doc, "fabric", "", false) {
        enum_value(c, fabric, "type", "/fabric", &["woven", "knit", "terry", "fleece", "leather", "cap", "other"], false);
        string(c, fabric, "name", "/fabric", OPTIONAL);
        string(c, fabric, "notes", "/fabric", OPTIONAL);
    }
    if let Some(stabilizer) = obj(c, doc, "stabilizer", "", false) {
        enum_value(c, stabilizer, "type", "/stabilizer", &["cutaway", "tearaway", "washaway", "heat-away", "none", "other"], false);
        string(c, stabilizer, "name", "/stabilizer", OPTIONAL);
    }
    let mut max_stitch_length: Option<f64> = None;
    if let Some(machine) = obj(c, doc, "machine", "", false) {
        max_stitch_length = num(c, machine, "maxStitchLength", "/machine", POSITIVE);
        num(c, machine, "minStitchLength", "/machine", NON_NEGATIVE);
        num(c, machine, "trimJumpLength", "/machine", NON_NEGATIVE);
        num(c, machine, "needles", "/machine", NumRule { integer: true, min: Some(1.0), ..ANY });
    }
    defaults(c, doc, "defaults", "");
    extensions(c, doc, "");

    let refs = Refs { threads: &threads, word: "thread", max_stitch_length };
    let scope = ObjectScope { refs, design_threads: Some(&threads), nested: false };
    let mut ids = Scope::default();
    if let Some(objects) = arr(c, doc, "objects", "", true) {
        object_list(c, objects, "/objects", scope, &mut ids);
    }
    if let Some(stitches) = get(doc, "stitches") {
        program(c, stitches, "/stitches", refs, Role::DesignCache(doc));
    }
}

// ── Font documents (SPEC.md §9) ──────────────────────────────────────

fn hex_cp(cp: u32) -> String {
    format!("U+{:04X}", cp)
}

fn font_document(c: &mut Checker, doc: Option<&Json>) {
    let doc = match doc {
        Some(doc @ Json::Obj(_)) => doc,
        _ => {
            c.error("", format!("font.json must hold a JSON object, not {}", kind_of(doc)));
            return;
        }
    };
    scan_finite(c, doc, "");
    num(c, doc, "unitsPerMm", "", REQUIRED_POSITIVE);
    string(c, doc, "family", "", REQUIRED_NON_EMPTY);
    for k in ["style", "fullName", "version"] {
        string(c, doc, k, "", OPTIONAL);
    }
    let kind = enum_value(c, doc, "kind", "", &["object", "stitch", "hybrid"], true);

    if let Some(metrics) = obj(c, doc, "metrics", "", true) {
        num(c, metrics, "referenceHeight", "/metrics", REQUIRED_POSITIVE);
        for k in ["capHeight", "xHeight", "ascender", "descender", "lineGap"] {
            if let Some(v) = num(c, metrics, k, "/metrics", ANY) {
                if v < 0.0 {
                    c.error(ptr("/metrics", k), format!("{} must not be negative: metrics are distances from the baseline (got {})", k, number_to_string(v)));
                }
            }
        }
    }
    if let Some(sizes) = obj(c, doc, "sizes", "", false) {
        let min = num(c, sizes, "min", "/sizes", POSITIVE);
        let max = num(c, sizes, "max", "/sizes", POSITIVE);
        let rec = num(c, sizes, "recommended", "/sizes", POSITIVE);
        if let (Some(min), Some(max)) = (min, max) {
            if min > max {
                c.warn("/sizes", "sizes.min is greater than sizes.max");
            }
        }
        if let Some(rec) = rec {
            if min.is_some_and(|min| rec < min) || max.is_some_and(|max| rec > max) {
                c.warn("/sizes/recommended", "sizes.recommended is outside min..max");
            }
        }
    }

    let mut size_ids = Scope::default();
    let stitch_sizes = arr(c, doc, "stitchSizes", "", false);
    // A font with `lettering` (SPEC.md §9.9) may leave its portable form out (an internal copy).
    if let (None, Some(kind @ ("stitch" | "hybrid"))) = (stitch_sizes, kind) {
        if get(doc, "stitchSizes").is_none() && get(doc, "lettering").is_none() {
            c.error("/stitchSizes", format!("stitchSizes is required for a {} font", kind));
        }
    }
    for (i, s) in stitch_sizes.unwrap_or(&[]).iter().enumerate() {
        let p = at("/stitchSizes", i);
        if !s.is_obj() {
            c.error(p, format!("a stitch size must be an object, not {}", kind_of(Some(s))));
            continue;
        }
        id(c, s, &p, "stitch size", Some(&mut size_ids));
        num(c, s, "height", &p, REQUIRED_POSITIVE);
        string(c, s, "label", &p, OPTIONAL);
        if let Some(range) = get(s, "scaleRange") {
            let rp = ptr(&p, "scaleRange");
            if let Some(r) = number_tuple(c, range, &rp, "scaleRange ([min, max])", 2) {
                if r[0].is_finite() && r[1].is_finite() {
                    if r[0] <= 0.0 {
                        c.error(rp, "scaleRange values must be greater than 0");
                    } else if r[0] > r[1] {
                        c.error(rp, format!("scaleRange min ({}) is greater than max ({})", number_to_string(r[0]), number_to_string(r[1])));
                    } else if r[0] > 1.0 || r[1] < 1.0 {
                        c.warn(rp, "scaleRange should include 1, the size the set was digitized at");
                    }
                }
            }
        }
    }

    if let Some(spacing) = obj(c, doc, "spacing", "", false) {
        num(c, spacing, "letter", "/spacing", ANY);
        num(c, spacing, "word", "/spacing", NON_NEGATIVE);
        num(c, spacing, "line", "/spacing", POSITIVE);
    }

    let thread_array = arr(c, doc, "threads", "", true);
    if thread_array.is_some_and(|list| list.is_empty()) {
        c.error("/threads", "a font needs at least one colour layer in threads");
    }
    let layers = match thread_array {
        Some(list) => thread_list(c, list, "/threads", "colour layer"),
        None => BTreeSet::new(),
    };

    defaults(c, doc, "defaults", "");
    let mut previous_max = f64::NEG_INFINITY;
    for (i, o) in arr(c, doc, "sizeOverrides", "", false).unwrap_or(&[]).iter().enumerate() {
        let p = at("/sizeOverrides", i);
        if !o.is_obj() {
            c.error(p, format!("a size override must be an object, not {}", kind_of(Some(o))));
            continue;
        }
        let max_size = num(c, o, "maxSize", &p, REQUIRED_POSITIVE);
        if get(o, "defaults").is_none() {
            c.error(ptr(&p, "defaults"), "defaults is required");
        }
        defaults(c, o, "defaults", &p);
        if let Some(max_size) = max_size {
            if max_size < previous_max {
                c.warn(ptr(&p, "maxSize"), "sizeOverrides should be sorted by maxSize, ascending");
            }
            previous_max = max_size;
        }
    }

    if let Some(joins) = obj(c, doc, "joins", "", false) {
        let join_type = enum_value(c, joins, "type", "/joins", &["none", "run", "touch"], false);
        let len = num(c, joins, "stitchLength", "/joins", POSITIVE);
        if join_type == Some("run") && len.is_none() && get(joins, "stitchLength").is_none() {
            c.warn("/joins", "joins of type \"run\" should set stitchLength");
        }
    }
    if let Some(fallbacks) = obj(c, doc, "fallbacks", "", false) {
        boolean(c, fallbacks, "case", "/fallbacks");
    }
    extensions(c, doc, "");

    // Glyphs
    let layer_refs = Refs { threads: &layers, word: "colour layer", max_stitch_length: None };
    let mut glyph_ids = Scope::default();
    let mut code_points: BTreeMap<u32, String> = BTreeMap::new();
    // (of, path, own id)
    let mut forms: Vec<(&str, String, &str)> = Vec::new();
    let glyphs = arr(c, doc, "glyphs", "", true).unwrap_or(&[]);
    for (i, g) in glyphs.iter().enumerate() {
        let p = at("/glyphs", i);
        if !g.is_obj() {
            c.error(p, format!("a glyph must be an object, not {}", kind_of(Some(g))));
            continue;
        }
        let gid = id(c, g, &p, "glyph", Some(&mut glyph_ids));
        if let Some(unicode) = arr(c, g, "unicode", &p, true) {
            let mut own: BTreeSet<u32> = BTreeSet::new();
            let unicode_path = ptr(&p, "unicode");
            for (k, entry) in unicode.iter().enumerate() {
                let up = at(&unicode_path, k);
                let cp = match entry {
                    Json::Num(n) if n.is_finite() && is_integer(*n) && *n >= 0.0 && *n <= 1114111.0 && !(55296.0..=57343.0).contains(n) => *n as u32,
                    _ => {
                        c.error(
                            up,
                            format!("unicode entries must be Unicode scalar values (integers 0..0x10FFFF, not surrogates), not {}", stringify(entry)),
                        );
                        continue;
                    }
                };
                if !own.insert(cp) {
                    c.warn(up, format!("{} is listed twice in this glyph", hex_cp(cp)));
                    continue;
                }
                match code_points.get(&cp) {
                    Some(other) => {
                        let message = format!("{} is also mapped by the glyph at {}; a code point must map to one glyph", hex_cp(cp), other);
                        c.error(up, message);
                    }
                    None => {
                        code_points.insert(cp, p.clone());
                    }
                }
            }
        }
        string(c, g, "name", &p, OPTIONAL);
        if let Some(form) = obj(c, g, "form", &p, false) {
            let fp = ptr(&p, "form");
            let of = string(c, form, "of", &fp, REQUIRED);
            string(c, form, "kind", &fp, REQUIRED);
            if let Some(of) = of {
                forms.push((of, ptr(&fp, "of"), gid.unwrap_or("")));
            }
        }
        let has_objects = get(g, "objects").is_some();
        let has_stitches = get(g, "stitches").is_some();
        num(c, g, "advance", &p, NumRule { required: has_objects, ..ANY });
        bounds(c, g, "bounds", &p);
        point(c, g, "entry", &p);
        point(c, g, "exit", &p);
        extensions(c, g, &p);

        if kind == Some("stitch") && has_objects {
            c.error(ptr(&p, "objects"), "a font of kind \"stitch\" must not have object glyphs; use kind \"hybrid\"");
        }
        if kind == Some("object") && has_stitches {
            c.error(ptr(&p, "stitches"), "a font of kind \"object\" must not have stitch glyphs; use kind \"hybrid\"");
        }

        if let Some(objects) = arr(c, g, "objects", &p, false) {
            let scope = ObjectScope { refs: layer_refs, design_threads: None, nested: false };
            object_list(c, objects, &ptr(&p, "objects"), scope, &mut Scope::default());
        }

        if let Some(sets) = arr(c, g, "stitches", &p, false) {
            let sets_path = ptr(&p, "stitches");
            let mut seen = Scope::default();
            for (k, s) in sets.iter().enumerate() {
                let sp = at(&sets_path, k);
                if !s.is_obj() {
                    c.error(sp, format!("a stitch set must be an object, not {}", kind_of(Some(s))));
                    continue;
                }
                if let Some(size) = string(c, s, "size", &sp, REQUIRED) {
                    if !size_ids.has(size) {
                        c.error(ptr(&sp, "size"), format!("stitch size \"{}\" is not defined in stitchSizes", size));
                    }
                    match seen.get(size) {
                        Some(first) => {
                            let message = format!("this glyph already has a stitch set for size \"{}\" ({})", size, first);
                            c.error(ptr(&sp, "size"), message);
                        }
                        None => seen.set(size, sp.clone()),
                    }
                }
                num(c, s, "advance", &sp, NumRule { required: true, ..ANY });
                bounds(c, s, "bounds", &sp);
                point(c, s, "entry", &sp);
                point(c, s, "exit", &sp);
                extensions(c, s, &sp);
                if let Some(prog) = required(c, s, "program", &sp, "program") {
                    program(c, prog, &ptr(&sp, "program"), layer_refs, Role::Source);
                }
            }
            let missing: Vec<String> = size_ids.order.iter().filter(|s| !seen.has(s)).map(|s| format!("\"{}\"", s)).collect();
            if !missing.is_empty() && !sets.is_empty() {
                c.warn(sets_path, format!("glyph should have a stitch set for every stitch size; missing {}", missing.join(", ")));
            }
        }
    }
    for (of, p, own) in forms {
        if !glyph_ids.has(of) {
            c.error(p, format!("form.of names glyph \"{}\", which does not exist", of));
        } else if of == own {
            c.warn(p, "a glyph should not be a form of itself");
        }
    }

    if let Some(kerning) = obj(c, doc, "kerning", "", false) {
        for (i, pair) in arr(c, kerning, "pairs", "/kerning", true).unwrap_or(&[]).iter().enumerate() {
            let p = at("/kerning/pairs", i);
            let names = match pair {
                Json::Arr(pair) if pair.len() == 3 => match (&pair[0], &pair[1], &pair[2]) {
                    (Json::Str(left), Json::Str(right), Json::Num(_)) => Some([left, right]),
                    _ => None,
                },
                _ => None,
            };
            let names = match names {
                Some(names) => names,
                None => {
                    c.error(p, "a kerning pair must be [leftGlyphId, rightGlyphId, value]");
                    continue;
                }
            };
            for (k, name) in names.iter().enumerate() {
                if !glyph_ids.has(name) {
                    c.error(at(&p, k), format!("kerning names glyph \"{}\", which does not exist", name));
                }
            }
        }
    }
}

// ── Manifest (SPEC.md §2.4) ──────────────────────────────────────────

const PART_ROLES: [&str; 8] = ["document", "metadata", "thumbnail", "preview", "asset", "stitches", "geometry", "extension"];

/// `0|[1-9][0-9]*`
fn is_version_number(text: &str) -> bool {
    !text.is_empty() && text.bytes().all(|b| b.is_ascii_digit()) && (text == "0" || !text.starts_with('0'))
}

fn manifest_document(c: &mut Checker, manifest: Option<&Json>) {
    let manifest = match manifest {
        Some(manifest @ Json::Obj(_)) => manifest,
        _ => {
            c.error("", format!("manifest.json must hold a JSON object, not {}", kind_of(manifest)));
            return;
        }
    };
    scan_finite(c, manifest, "");
    if let Some(version) = string(c, manifest, "oef", "", REQUIRED) {
        match version.split_once('.').filter(|(major, minor)| is_version_number(major) && is_version_number(minor)) {
            None => c.error("/oef", format!("oef must be a version \"<major>.<minor>\" (got \"{}\")", version)),
            Some((major, _)) => {
                if major != "0" {
                    c.error("/oef", format!("OEF {} is not a version this validator implements ({})", version, OEF_VERSION));
                } else if version != OEF_VERSION {
                    c.warn("/oef", format!("OEF {} is not {}, the version this validator implements", version, OEF_VERSION));
                }
            }
        }
    }
    let package_type = get(manifest, "type");
    let known_type = package_type.and_then(Json::as_str).and_then(PackageType::from_name);
    match package_type {
        None => c.error("/type", "type is required"),
        Some(_) if known_type.is_some() => {}
        Some(other) => c.error("/type", format!("type must be \"design\" or \"font\" (got {})", stringify(other))),
    }
    let document = string(c, manifest, "document", "", REQUIRED);
    let document_path = known_type.map(PackageType::document_path);
    if let (Some(document), Some(document_path), Some(known_type)) = (document, document_path, known_type) {
        if document != document_path {
            c.error("/document", format!("document must be \"{}\" for a {} package (got \"{}\")", document_path, known_type.name(), document));
        }
    }
    if let Some(generator) = obj(c, manifest, "generator", "", true) {
        string(c, generator, "name", "/generator", REQUIRED_NON_EMPTY);
        string(c, generator, "version", "/generator", OPTIONAL);
        string(c, generator, "url", "/generator", OPTIONAL);
    }
    let created = date_time(c, manifest, "created", "");
    let modified = date_time(c, manifest, "modified", "");
    if let (Some(created), Some(modified)) = (created, modified) {
        if !created.is_empty() && !modified.is_empty() {
            // `Date.parse(modified) < Date.parse(created)`; see the module comment.
            match (rfc3339_time(modified), rfc3339_time(created)) {
                (Some(modified), Some(created)) => {
                    if modified < created {
                        c.warn("/modified", "modified is earlier than created");
                    }
                }
                // One that is not a date (NaN) settles it whatever the other is.
                (Some(time), None) | (None, Some(time)) if time.is_nan() => {}
                _ => c.exact = false,
            }
        }
    }

    if let Some(parts) = arr(c, manifest, "parts", "", true) {
        let mut paths = Scope::default();
        let mut saw_metadata = false;
        let mut saw_document = false;
        for (i, part) in parts.iter().enumerate() {
            let p = at("/parts", i);
            if !part.is_obj() {
                c.error(p, format!("a part entry must be an object, not {}", kind_of(Some(part))));
                continue;
            }
            let path = string(c, part, "path", &p, REQUIRED);
            let media_type = string(c, part, "mediaType", &p, REQUIRED_NON_EMPTY);
            let role = enum_value(c, part, "role", &p, &PART_ROLES, true);
            let ns = string(c, part, "namespace", &p, OPTIONAL);
            if role == Some(PACKED_STITCHES_ROLE) && media_type.is_some_and(|m| m != PACKED_STITCHES_MEDIA_TYPE) {
                c.warn(ptr(&p, "mediaType"), format!("a stitches part should have media type {}", PACKED_STITCHES_MEDIA_TYPE));
            }
            if let Some(path) = path {
                if let Some(problem) = zip_name_problem(path) {
                    c.error(ptr(&p, "path"), format!("path \"{}\" is not a valid entry name: it {}", path, problem));
                }
                if path == "mimetype" || path == "manifest.json" {
                    c.error(ptr(&p, "path"), format!("\"{}\" must not be listed in parts", path));
                }
                match paths.get(path) {
                    Some(first) => {
                        let message = format!("\"{}\" is listed twice (first at {})", path, first);
                        c.error(ptr(&p, "path"), message);
                    }
                    None => paths.set(path, ptr(&p, "path")),
                }
                if path == "metadata.json" {
                    saw_metadata = true;
                }
                if Some(path) == document_path {
                    saw_document = true;
                }
            }
            if role == Some("metadata") && path.is_some_and(|path| path != "metadata.json") {
                c.error(ptr(&p, "role"), "role \"metadata\" is for metadata.json");
            }
            if let (Some("document"), Some(path), Some(document_path)) = (role, path, document_path) {
                if path != document_path {
                    c.error(ptr(&p, "role"), format!("role \"document\" is for {}", document_path));
                }
            }
            if role == Some("extension") {
                match ns {
                    None => c.error(ptr(&p, "namespace"), "an extension part needs its namespace"),
                    Some(ns) => {
                        if !is_valid_namespace(ns) {
                            c.error(ptr(&p, "namespace"), format!("\"{}\" is not a valid namespace", ns));
                        }
                        if path.is_some_and(|path| namespace_from_path(path) != Some(ns)) {
                            c.error(ptr(&p, "path"), format!("an extension part for \"{}\" must be stored under extensions/{}/", ns, ns));
                        }
                    }
                }
            }
        }
        if !saw_metadata {
            c.error("/parts", "parts must list metadata.json");
        }
        if let (Some(document_path), false) = (document_path, saw_document) {
            c.error("/parts", format!("parts must list {}", document_path));
        }
    }

    let used = namespace_list(c, manifest, "extensionsUsed");
    let required_list = namespace_list(c, manifest, "extensionsRequired");
    if let Some(required_list) = required_list.filter(|list| !list.is_empty()) {
        c.warn("/extensionsRequired", "writers should keep extensionsRequired empty: an OEF file should sew correctly in any conforming reader");
        for (i, ns) in required_list.iter().enumerate() {
            if !used.as_ref().is_some_and(|used| used.contains(ns)) {
                c.warn(at("/extensionsRequired", i), format!("\"{}\" is required but not listed in extensionsUsed", ns));
            }
        }
    }
}

/// The strings of a list of namespaces (`None` when the member is absent or
/// not an array; an entry that is not a string is reported and left out).
fn namespace_list<'a>(c: &mut Checker, o: &'a Json, key: &str) -> Option<Vec<&'a str>> {
    let list = arr(c, o, key, "", false)?;
    let mut out: Vec<&str> = Vec::new();
    for (i, ns) in list.iter().enumerate() {
        let p = format!("/{}/{}", key, i);
        let ns = match ns {
            Json::Str(ns) => ns.as_str(),
            _ => {
                c.error(p, format!("{} entries must be strings", key));
                continue;
            }
        };
        if !is_valid_namespace(ns) {
            c.error(p.clone(), format!("\"{}\" is not a valid namespace", ns));
        }
        if out.contains(&ns) {
            c.warn(p, format!("\"{}\" is listed twice", ns));
        }
        out.push(ns);
    }
    Some(out)
}

// ── Metadata (SPEC.md §3) ────────────────────────────────────────────

/// `/^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/`
fn looks_like_language_tag(text: &str) -> bool {
    let mut subtags = text.split('-');
    let primary = subtags.next().unwrap_or("");
    (2..=8).contains(&primary.len())
        && primary.bytes().all(|b| b.is_ascii_alphabetic())
        && subtags.all(|subtag| (1..=8).contains(&subtag.len()) && subtag.bytes().all(|b| b.is_ascii_alphanumeric()))
}

fn metadata_document(c: &mut Checker, metadata: Option<&Json>) {
    let metadata = match metadata {
        Some(metadata @ Json::Obj(_)) => metadata,
        _ => {
            c.error("", format!("metadata.json must hold a JSON object, not {}", kind_of(metadata)));
            return;
        }
    };
    scan_finite(c, metadata, "");
    for k in ["title", "description", "copyright"] {
        string(c, metadata, k, "", OPTIONAL);
    }
    if let Some(language) = string(c, metadata, "language", "", OPTIONAL) {
        if !looks_like_language_tag(language) {
            c.warn("/language", format!("\"{}\" does not look like a BCP 47 language tag", language));
        }
    }
    for (i, k) in arr(c, metadata, "keywords", "", false).unwrap_or(&[]).iter().enumerate() {
        if !matches!(k, Json::Str(_)) {
            c.error(at("/keywords", i), "keywords must be strings");
        }
    }
    for (i, a) in arr(c, metadata, "authors", "", false).unwrap_or(&[]).iter().enumerate() {
        let p = at("/authors", i);
        if !a.is_obj() {
            c.error(p, format!("an author must be an object, not {}", kind_of(Some(a))));
            continue;
        }
        string(c, a, "name", &p, REQUIRED_NON_EMPTY);
        for k in ["role", "url", "email"] {
            string(c, a, k, &p, OPTIONAL);
        }
    }
    if let Some(license) = obj(c, metadata, "license", "", false) {
        let spdx = string(c, license, "spdx", "/license", OPTIONAL);
        let name = string(c, license, "name", "/license", OPTIONAL);
        let url = string(c, license, "url", "/license", OPTIONAL);
        let text = string(c, license, "text", "/license", OPTIONAL);
        if spdx.is_none() && name.is_none() {
            c.warn("/license", "a licence should give spdx, or a name with url and/or text");
        } else if spdx.is_none() && url.is_none() && text.is_none() {
            c.warn("/license", "a licence with no SPDX id should give its url and/or text");
        }
    }
    if let Some(permissions) = obj(c, metadata, "permissions", "", false) {
        for k in ["commercialUse", "modification", "conversion", "redistribution"] {
            boolean(c, permissions, k, "/permissions");
        }
        string(c, permissions, "notes", "/permissions", OPTIONAL);
    }
    for (i, e) in arr(c, metadata, "provenance", "", false).unwrap_or(&[]).iter().enumerate() {
        let p = at("/provenance", i);
        if !e.is_obj() {
            c.error(p, format!("a provenance entry must be an object, not {}", kind_of(Some(e))));
            continue;
        }
        string(c, e, "action", &p, REQUIRED_NON_EMPTY);
        date_time(c, e, "date", &p);
        if let Some(tool) = obj(c, e, "tool", &p, false) {
            let tp = ptr(&p, "tool");
            string(c, tool, "name", &tp, REQUIRED_NON_EMPTY);
            string(c, tool, "version", &tp, OPTIONAL);
            string(c, tool, "url", &tp, OPTIONAL);
        }
        if let Some(from) = obj(c, e, "from", &p, false) {
            let fp = ptr(&p, "from");
            if let Some(format_name) = string(c, from, "format", &fp, REQUIRED_NON_EMPTY) {
                if format_name != format_name.to_lowercase() {
                    c.warn(ptr(&fp, "format"), "format should be the lower-case file extension");
                }
            }
            string(c, from, "name", &fp, OPTIONAL);
            num(c, from, "size", &fp, NumRule { integer: true, min: Some(0.0), ..ANY });
            if let Some(sha) = string(c, from, "sha256", &fp, OPTIONAL) {
                if !is_lower_hex(sha, 64) {
                    c.error(ptr(&fp, "sha256"), "sha256 must be 64 lowercase hex digits");
                }
            }
        }
        string(c, e, "notes", &p, OPTIONAL);
    }
    if let Some(source) = obj(c, metadata, "source", "", false) {
        for k in ["url", "sku", "name"] {
            string(c, source, k, "/source", OPTIONAL);
        }
    }
    extensions(c, metadata, "");
}

// ── The documents, one by one ────────────────────────────────────────

fn run(check: impl FnOnce(&mut Checker)) -> (Vec<OefIssue>, bool) {
    let mut c = Checker::new();
    check(&mut c);
    (c.issues, c.exact)
}

fn exact(result: (Vec<OefIssue>, bool)) -> Option<Vec<OefIssue>> {
    if result.1 {
        Some(result.0)
    } else {
        None
    }
}

/// Check a `design.json` document.
pub fn validate_design_document(doc: &Json) -> Vec<OefIssue> {
    run(|c| design_document(c, Some(doc))).0
}

/// Check a `font.json` document.
pub fn validate_font_document(doc: &Json) -> Vec<OefIssue> {
    run(|c| font_document(c, Some(doc))).0
}

/// Check a `manifest.json` object.
pub fn validate_manifest(manifest: &Json) -> Vec<OefIssue> {
    run(|c| manifest_document(c, Some(manifest))).0
}

/// Check a `metadata.json` object.
pub fn validate_metadata(metadata: &Json) -> Vec<OefIssue> {
    run(|c| metadata_document(c, Some(metadata))).0
}

/// As `validate_design_document`, for a value that may be missing
/// (JavaScript's `undefined`); `None` where the TypeScript's answer depends on
/// its JavaScript engine (see the module comment).
pub fn validate_design_document_exact(doc: Option<&Json>) -> Option<Vec<OefIssue>> {
    exact(run(|c| design_document(c, doc)))
}

/// As `validate_font_document`; see `validate_design_document_exact`.
pub fn validate_font_document_exact(doc: Option<&Json>) -> Option<Vec<OefIssue>> {
    exact(run(|c| font_document(c, doc)))
}

/// As `validate_manifest`; see `validate_design_document_exact`.
pub fn validate_manifest_exact(manifest: Option<&Json>) -> Option<Vec<OefIssue>> {
    exact(run(|c| manifest_document(c, manifest)))
}

/// As `validate_metadata`; see `validate_design_document_exact`.
pub fn validate_metadata_exact(metadata: Option<&Json>) -> Option<Vec<OefIssue>> {
    exact(run(|c| metadata_document(c, metadata)))
}

// ── Packages ─────────────────────────────────────────────────────────

const PNG_SIGNATURE: [u8; 8] = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/// One of a package's binary parts, as `validate_package` reads it.
#[derive(Clone, Copy, Debug)]
pub struct PackagePart<'a> {
    /// The part's members other than its data: `path`, `mediaType`, `role`,
    /// `namespace` (see `part_members`). Anything, as a file may hold anything.
    pub members: &'a Json,
    /// The part's bytes; `None` when it has none (`data` is not a `Uint8Array`).
    pub data: Option<&'a [u8]>,
}

/// A package, as `validate_package` reads it: loose, so that a package that
/// is not what its type says can be described. `None` is JavaScript's
/// `undefined` (a missing member).
#[derive(Clone, Copy, Debug)]
pub struct PackageView<'a> {
    /// `pkg.type`: `"design"` or `"font"`.
    pub package_type: Option<&'a Json>,
    pub manifest: Option<&'a Json>,
    pub metadata: Option<&'a Json>,
    pub document: Option<&'a Json>,
    /// `pkg.parts`; `None` when it is not an array.
    pub parts: Option<&'a [PackagePart<'a>]>,
}

/// The members of a binary part, for `PackagePart::members`.
pub fn part_members(path: &str, media_type: &str, role: &str, namespace: Option<&str>) -> Json {
    let mut members = alloc::vec![
        (String::from("path"), Json::Str(String::from(path))),
        (String::from("mediaType"), Json::Str(String::from(media_type))),
        (String::from("role"), Json::Str(String::from(role))),
    ];
    if let Some(namespace) = namespace {
        members.push((String::from("namespace"), Json::Str(String::from(namespace))));
    }
    Json::Obj(members)
}

/// `a === b` for two JSON values read from different places: two objects or
/// two arrays are never the same one.
fn strict_equal(a: Option<&Json>, b: Option<&Json>) -> bool {
    match (a, b) {
        (None, None) | (Some(Json::Null), Some(Json::Null)) => true,
        (Some(Json::Bool(a)), Some(Json::Bool(b))) => a == b,
        (Some(Json::Num(a)), Some(Json::Num(b))) => a == b,
        (Some(Json::Str(a)), Some(Json::Str(b))) => a == b,
        _ => false,
    }
}

fn package(pkg: &PackageView<'_>) -> (Vec<OefIssue>, bool) {
    let mut out: Vec<OefIssue> = Vec::new();
    let mut is_exact = true;
    fn add(out: &mut Vec<OefIssue>, part: &str, issues: Vec<OefIssue>) {
        for mut issue in issues {
            issue.part = Some(String::from(part));
            out.push(issue);
        }
    }
    let package_type = match pkg.package_type.and_then(Json::as_str).and_then(PackageType::from_name) {
        Some(package_type) => package_type,
        None => {
            out.push(OefIssue {
                severity: Severity::Error,
                path: String::new(),
                message: format!("package type must be \"design\" or \"font\" (got {})", stringify_or_undefined(pkg.package_type)),
                part: None,
            });
            return (out, true);
        }
    };
    let document_path = package_type.document_path();
    let mut sub = |out: &mut Vec<OefIssue>, part: &str, result: (Vec<OefIssue>, bool)| {
        is_exact &= result.1;
        add(out, part, result.0);
    };
    sub(&mut out, "manifest.json", run(|c| manifest_document(c, pkg.manifest)));
    sub(&mut out, "metadata.json", run(|c| metadata_document(c, pkg.metadata)));
    sub(
        &mut out,
        document_path,
        run(|c| match package_type {
            PackageType::Design => design_document(c, pkg.document),
            PackageType::Font => font_document(c, pkg.document),
        }),
    );

    let mut c = Checker::new();
    let empty = Json::Obj(Vec::new());
    let manifest = pkg.manifest.filter(|m| m.is_obj()).unwrap_or(&empty);
    if let Some(manifest_type) = manifest.get("type") {
        if manifest_type.as_str() != Some(package_type.name()) {
            c.error("/type", format!("manifest.type is {} but the package is a {}", stringify(manifest_type), package_type.name()));
        }
    }

    // The manifest's entry for each path (the last one, for a path listed twice).
    let mut listed: BTreeMap<&str, &Json> = BTreeMap::new();
    let manifest_parts: &[Json] = manifest.get("parts").and_then(Json::as_arr).unwrap_or(&[]);
    for p in manifest_parts {
        if let (true, Some(Json::Str(path))) = (p.is_obj(), p.get("path")) {
            listed.insert(path.as_str(), p);
        }
    }

    let mut part_issues = Checker::new();
    let reserved = ["mimetype", "manifest.json", "metadata.json", "design.json", "font.json"];
    let mut seen: BTreeSet<&str> = BTreeSet::new();
    let parts: &[PackagePart<'_>] = pkg.parts.unwrap_or(&[]);
    for (i, part) in parts.iter().enumerate() {
        let p = format!("/{}", i);
        let members = part.members;
        if !members.is_obj() {
            part_issues.error(p, "a part must be an object");
            continue;
        }
        let path = match members.get("path") {
            Some(Json::Str(path)) => path.as_str(),
            _ => {
                part_issues.error(ptr(&p, "path"), "a part needs a path");
                continue;
            }
        };
        if let Some(problem) = zip_name_problem(path) {
            part_issues.error(ptr(&p, "path"), format!("\"{}\" is not a valid entry name: it {}", path, problem));
        }
        if reserved.contains(&path) {
            part_issues.error(ptr(&p, "path"), format!("\"{}\" is reserved for the package's own entries", path));
        }
        if !seen.insert(path) {
            part_issues.error(ptr(&p, "path"), format!("\"{}\" appears twice", path));
        }
        if part.data.is_none() {
            part_issues.error(ptr(&p, "data"), "part data must be a Uint8Array");
        }
        if !matches!(members.get("mediaType"), Some(Json::Str(media_type)) if !media_type.is_empty()) {
            part_issues.error(ptr(&p, "mediaType"), "a part needs a media type");
        }
        let role_value = members.get("role");
        let role = role_value.and_then(Json::as_str);
        if !role.is_some_and(|role| PART_ROLES.contains(&role)) {
            part_issues.warn(ptr(&p, "role"), format!("unknown part role {}", stringify_or_undefined(role_value)));
        }
        if let Some(role @ ("document" | "metadata")) = role {
            part_issues.error(ptr(&p, "role"), format!("role \"{}\" is for the package's own parts", role));
        }
        if role == Some("extension") {
            // `part.namespace ?? namespaceFromPath(path)`, then compared with `!==`.
            let from_path = namespace_from_path(path);
            match get(members, "namespace") {
                None => {
                    if from_path.is_none() {
                        part_issues.error(ptr(&p, "namespace"), "an extension part needs a namespace");
                    }
                }
                Some(ns) => {
                    if from_path.is_none() || ns.as_str() != from_path {
                        // A namespace that is not a string is shown as a template string shows it.
                        let shown = match ns {
                            Json::Str(ns) => ns.clone(),
                            other => crate::stitch_program::to_js_string(other),
                        };
                        part_issues.error(ptr(&p, "path"), format!("an extension part for \"{}\" must be stored under extensions/{}/", shown, shown));
                    }
                }
            }
        }
        if path == "thumbnail.png" && part.data.is_some_and(|data| !data.starts_with(&PNG_SIGNATURE)) {
            part_issues.warn(ptr(&p, "data"), "thumbnail.png is not a PNG");
        }
        match listed.get(path) {
            None => c.error("/parts", format!("parts does not list \"{}\" (writeOefPackage regenerates this list)", path)),
            Some(listing) => {
                if !strict_equal(listing.get("role"), role_value) || !strict_equal(listing.get("mediaType"), members.get("mediaType")) {
                    c.warn("/parts", format!("the manifest's entry for \"{}\" disagrees with the part's role or media type", path));
                }
            }
        }
    }
    for (i, p) in manifest_parts.iter().enumerate() {
        if let (true, Some(Json::Str(path))) = (p.is_obj(), p.get("path")) {
            if path != "metadata.json" && path != document_path && !seen.contains(path.as_str()) {
                c.error(format!("/parts/{}/path", i), format!("parts lists \"{}\", which is not in the package", path));
            }
        }
    }

    // Packed programs (SPEC.md §5.5), in a package that has not been expanded (the package reader expands them).
    let mut doc_issues = Checker::new();
    let mut by_path: BTreeMap<&str, &PackagePart<'_>> = BTreeMap::new();
    for part in parts {
        if let (true, Some(Json::Str(path))) = (part.members.is_obj(), part.members.get("path")) {
            by_path.entry(path.as_str()).or_insert(part);
        }
    }
    let null = Json::Null;
    let document = pkg.document.unwrap_or(&null);
    let threads = thread_ids(document);
    for_each_stitch_program(package_type, document, &mut |program, pointer| {
        let (reference, part_path) = match get(program, "packed") {
            Some(reference @ Json::Obj(_)) => match reference.get("part") {
                Some(Json::Str(part_path)) => (reference, part_path.as_str()),
                _ => return,
            },
            _ => return,
        };
        let p = ptr(pointer, "packed");
        let part = match by_path.get(part_path) {
            Some(part) => part,
            None => {
                doc_issues.error(ptr(&p, "part"), format!("\"{}\" is not a part of the package", part_path));
                return;
            }
        };
        let role = part.members.get("role");
        if role.and_then(Json::as_str) != Some(PACKED_STITCHES_ROLE) {
            doc_issues.error(ptr(&p, "part"), format!("\"{}\" has role {}, not \"{}\"", part_path, stringify_or_undefined(role), PACKED_STITCHES_ROLE));
        }
        let integer = |key: &str| reference.get(key).and_then(Json::as_f64).filter(|v| v.is_finite() && is_integer(*v) && *v >= 0.0);
        let (data, offset, length) = match (part.data, integer("offset"), integer("length")) {
            (Some(data), Some(offset), Some(length)) => (data, offset, length),
            _ => return,
        };
        let end = offset + length;
        if end > data.len() as f64 {
            doc_issues.error(
                p,
                format!("bytes {} to {} are outside \"{}\", which has {} bytes", number_to_string(offset), number_to_string(end), part_path, data.len()),
            );
            return;
        }
        if let Err(e) = decode_packed_ops(data, &threads, offset as usize, end as usize) {
            doc_issues.error(p, format!("the packed program is malformed: {}", e.message));
        }
    });
    add(&mut out, document_path, doc_issues.issues);

    // A namespace that is neither missing nor a string is one JavaScript value among the strings: not told apart here.
    if parts.iter().any(|part| part.members.is_obj() && get(part.members, "namespace").is_some_and(|ns| ns.as_str().is_none())) {
        is_exact = false;
    }
    let found: Vec<String> = {
        let named: Vec<PartNamespace<'_>> = parts
            .iter()
            .filter_map(|part| match (part.members.is_obj(), part.members.get("path")) {
                (true, Some(Json::Str(path))) => Some(PartNamespace {
                    path: path.as_str(),
                    role: part.members.get("role").and_then(Json::as_str).unwrap_or(""),
                    namespace: get(part.members, "namespace").and_then(Json::as_str),
                }),
                _ => None,
            })
            .collect();
        collect_extensions_used(document, pkg.metadata.unwrap_or(&null), &named)
    };
    let declared: &[Json] = manifest.get("extensionsUsed").and_then(Json::as_arr).unwrap_or(&[]);
    for ns in &found {
        if !declared.iter().any(|d| d.as_str() == Some(ns.as_str())) {
            c.warn("/extensionsUsed", format!("namespace \"{}\" is used but not listed in extensionsUsed", ns));
        }
    }
    for (i, ns) in declared.iter().enumerate() {
        if let Json::Str(ns) = ns {
            if !found.contains(ns) {
                c.warn(at("/extensionsUsed", i), format!("\"{}\" is listed but does not appear in the package", ns));
            }
        }
    }

    add(&mut out, "manifest.json", c.issues);
    add(&mut out, "parts", part_issues.issues);
    (out, is_exact)
}

/// Check a whole package: manifest, metadata and document, and that they
/// agree with each other and with the package's parts. Each issue's `part`
/// names the part its path points into.
pub fn validate_package(pkg: &PackageView<'_>) -> Vec<OefIssue> {
    package(pkg).0
}

/// As `validate_package`; `None` where the TypeScript's answer depends on its
/// JavaScript engine (see the module comment).
pub fn validate_package_exact(pkg: &PackageView<'_>) -> Option<Vec<OefIssue>> {
    exact(package(pkg))
}
