// SPDX-License-Identifier: Apache-2.0
//! The JSON value every OEF document is: manifests, objects, validation
//! issues. Object keys keep their insertion order, as a JavaScript object does.
//!
//! `parse` is `JSON.parse` and `stringify` is `JSON.stringify`: the same texts
//! accepted and refused, numbers read and printed as ECMAScript reads and
//! prints them, and objects in JavaScript's property order (array-index keys
//! first, ascending, then the others as they were added; a repeated key keeps
//! its first place and its last value). A member named `__proto__` is a member
//! like any other, as it is in what `JSON.parse` returns.
//!
//! Two things a Rust `String` cannot do that a JavaScript string can:
//! hold an unpaired surrogate (`"\ud800"`), which `parse` replaces with U+FFFD
//! and reports in `ParseNotes`; and nest without limit: `parse` refuses text
//! nested deeper than `MAX_DEPTH`, so every recursive walk over a parsed
//! value is bounded.

use alloc::format;
use alloc::string::String;
use alloc::vec::Vec;
use core::fmt::Write;

#[derive(Clone, Debug, PartialEq)]
pub enum Json {
    Null,
    Bool(bool),
    Num(f64),
    Str(String),
    Arr(Vec<Json>),
    /// Keys in insertion order.
    Obj(Vec<(String, Json)>),
}

impl Json {
    pub fn get(&self, key: &str) -> Option<&Json> {
        match self {
            Json::Obj(entries) => entries.iter().find(|(k, _)| k == key).map(|(_, v)| v),
            _ => None,
        }
    }
    pub fn as_str(&self) -> Option<&str> {
        match self {
            Json::Str(s) => Some(s),
            _ => None,
        }
    }
    pub fn as_f64(&self) -> Option<f64> {
        match self {
            Json::Num(n) => Some(*n),
            _ => None,
        }
    }
    pub fn as_bool(&self) -> Option<bool> {
        match self {
            Json::Bool(b) => Some(*b),
            _ => None,
        }
    }
    pub fn as_arr(&self) -> Option<&[Json]> {
        match self {
            Json::Arr(a) => Some(a),
            _ => None,
        }
    }
    pub fn as_obj(&self) -> Option<&[(String, Json)]> {
        match self {
            Json::Obj(o) => Some(o),
            _ => None,
        }
    }
}

// ── Building and editing ─────────────────────────────────────────────

impl Json {
    /// `{}`.
    pub fn object() -> Json {
        Json::Obj(Vec::new())
    }
    /// `[]`.
    pub fn array() -> Json {
        Json::Arr(Vec::new())
    }
    /// A string value.
    pub fn string(s: impl Into<String>) -> Json {
        Json::Str(s.into())
    }
    /// An object from members already in JavaScript property order.
    pub fn from_entries(entries: Vec<(String, Json)>) -> Json {
        Json::Obj(entries)
    }

    pub fn is_null(&self) -> bool {
        matches!(self, Json::Null)
    }
    pub fn is_arr(&self) -> bool {
        matches!(self, Json::Arr(_))
    }
    /// `value !== null && typeof value === 'object' && !Array.isArray(value)`.
    pub fn is_obj(&self) -> bool {
        matches!(self, Json::Obj(_))
    }
    /// `typeof value` (`"object"` for `null`, arrays and objects).
    pub fn type_of(&self) -> &'static str {
        match self {
            Json::Null | Json::Arr(_) | Json::Obj(_) => "object",
            Json::Bool(_) => "boolean",
            Json::Num(_) => "number",
            Json::Str(_) => "string",
        }
    }

    pub fn get_mut(&mut self, key: &str) -> Option<&mut Json> {
        match self {
            Json::Obj(entries) => entries.iter_mut().find(|(k, _)| k == key).map(|(_, v)| v),
            _ => None,
        }
    }
    /// `key in object` for an own member.
    pub fn has(&self, key: &str) -> bool {
        self.get(key).is_some()
    }
    /// `object[key] = value` on an object (nothing on any other value): an
    /// existing member keeps its place, a new one goes where JavaScript puts it.
    pub fn set(&mut self, key: &str, value: Json) {
        if let Json::Obj(entries) = self {
            set_member(entries, key, value);
        }
    }
    /// `delete object[key]`; the value it had.
    pub fn remove(&mut self, key: &str) -> Option<Json> {
        match self {
            Json::Obj(entries) => remove_member(entries, key),
            _ => None,
        }
    }

    /// `JSON.parse(text)`. See `parse`.
    pub fn parse(text: &str) -> core::result::Result<Json, ParseError> {
        parse(text)
    }
    /// `JSON.stringify(value)`.
    pub fn stringify(&self) -> String {
        let mut out = String::new();
        write_json(self, &mut out, NonFinite::Null);
        out
    }
    /// `JSON.stringify(value, null, indent)`; `indent` is clamped to 10 as
    /// JavaScript clamps it, and 0 is `stringify`.
    pub fn stringify_pretty(&self, indent: usize) -> String {
        let indent = indent.min(10);
        if indent == 0 {
            return self.stringify();
        }
        let mut out = String::new();
        write_pretty(self, indent, 0, &mut out);
        out
    }
    /// As `stringify`, but an infinite number is written `1e999` / `-1e999`
    /// and negative zero `-0`, which `JSON.parse` (and `parse`) read back as
    /// the same numbers: for carrying a value to another process whole. NaN
    /// is still `null`.
    pub fn stringify_lossless(&self) -> String {
        let mut out = String::new();
        write_json(self, &mut out, NonFinite::Overflow);
        out
    }
}

/// `object[key] = value` on a member list in JavaScript property order.
pub fn set_member(entries: &mut Vec<(String, Json)>, key: &str, value: Json) {
    if let Some(slot) = entries.iter_mut().find(|(k, _)| k == key) {
        slot.1 = value;
        return;
    }
    match array_index(key) {
        Some(index) => {
            // Array-index keys come first, in ascending order.
            let at = entries
                .iter()
                .position(|(k, _)| match array_index(k) {
                    Some(other) => other > index,
                    None => true,
                })
                .unwrap_or(entries.len());
            entries.insert(at, (String::from(key), value));
        }
        None => entries.push((String::from(key), value)),
    }
}

/// `delete object[key]` on a member list; the value it had.
pub fn remove_member(entries: &mut Vec<(String, Json)>, key: &str) -> Option<Json> {
    let at = entries.iter().position(|(k, _)| k == key)?;
    Some(entries.remove(at).1)
}

/// The number `key` is as an array index (a canonical decimal integer from 0
/// to 2^32 - 2), which JavaScript lists before an object's other keys.
pub fn array_index(key: &str) -> Option<u32> {
    let b = key.as_bytes();
    if b.is_empty() || b.len() > 10 || (b[0] == b'0' && b.len() > 1) {
        return None;
    }
    let mut v: u64 = 0;
    for &c in b {
        if !c.is_ascii_digit() {
            return None;
        }
        v = v * 10 + u64::from(c - b'0');
    }
    if v <= 4_294_967_294 {
        Some(v as u32)
    } else {
        None
    }
}

/// Members in JavaScript property order: array-index keys ascending, then the
/// rest in the order given. A repeated key keeps its first place (among the
/// rest) and its last value.
pub fn js_ordered(mut entries: Vec<(String, Json)>) -> Vec<(String, Json)> {
    let n = entries.len();
    let mut plain = true;
    if n <= 16 {
        'check: for i in 0..n {
            if array_index(&entries[i].0).is_some() {
                plain = false;
                break;
            }
            for j in 0..i {
                if entries[j].0 == entries[i].0 {
                    plain = false;
                    break 'check;
                }
            }
        }
    } else {
        let mut order: Vec<usize> = (0..n).collect();
        order.sort_unstable_by(|&a, &b| entries[a].0.cmp(&entries[b].0));
        plain = !order.windows(2).any(|w| entries[w[0]].0 == entries[w[1]].0) && !entries.iter().any(|(k, _)| array_index(k).is_some());
    }
    if plain {
        return entries;
    }

    // Repeated keys: the first occurrence takes the last one's value.
    let mut order: Vec<usize> = (0..n).collect();
    order.sort_by(|&a, &b| entries[a].0.cmp(&entries[b].0).then(a.cmp(&b)));
    let mut slots: Vec<Option<(String, Json)>> = entries.drain(..).map(Some).collect();
    let mut run = 0;
    while run < n {
        let mut end = run + 1;
        while end < n && slots[order[end]].as_ref().map(|e| &e.0) == slots[order[run]].as_ref().map(|e| &e.0) {
            end += 1;
        }
        if end - run > 1 {
            let last = slots[order[end - 1]].take();
            for &dropped in &order[run + 1..end - 1] {
                slots[dropped] = None;
            }
            if let (Some(first), Some(last)) = (slots[order[run]].as_mut(), last) {
                first.1 = last.1;
            }
        }
        run = end;
    }
    let mut indexed: Vec<(u32, (String, Json))> = Vec::new();
    let mut rest: Vec<(String, Json)> = Vec::new();
    for entry in slots.into_iter().flatten() {
        match array_index(&entry.0) {
            Some(index) => indexed.push((index, entry)),
            None => rest.push(entry),
        }
    }
    indexed.sort_by_key(|(index, _)| *index);
    let mut out: Vec<(String, Json)> = indexed.into_iter().map(|(_, e)| e).collect();
    out.append(&mut rest);
    out
}

// ── Strings as JavaScript sees them ──────────────────────────────────

/// `text.length`: UTF-16 code units.
pub fn utf16_len(text: &str) -> usize {
    text.chars().map(char::len_utf16).sum()
}

/// The order of JavaScript's default `Array.prototype.sort` and of `<` on
/// strings: by UTF-16 code units.
pub fn cmp_utf16(a: &str, b: &str) -> core::cmp::Ordering {
    // ASCII sorts the same in every encoding.
    if a.is_ascii() && b.is_ascii() {
        return a.cmp(b);
    }
    a.encode_utf16().cmp(b.encode_utf16())
}

impl Json {
    /// Whether a number that is not finite is anywhere in the value.
    pub fn has_non_finite(&self) -> bool {
        match self {
            Json::Num(n) => !n.is_finite(),
            Json::Arr(items) => items.iter().any(Json::has_non_finite),
            Json::Obj(entries) => entries.iter().any(|(_, member)| member.has_non_finite()),
            _ => false,
        }
    }
}

// ── Numbers as ECMAScript prints them ────────────────────────────────

/// `String(value)` for a number (ECMAScript `Number::toString`): the
/// shortest digits that read back as the same number, `1e21` and up and
/// below `1e-6` in exponent form, `NaN`, `Infinity`, and `0` for both zeros.
pub fn number_to_string(value: f64) -> String {
    let mut out = String::new();
    write_number(value, &mut out);
    out
}

/// A formatted number, without an allocation.
struct Scratch {
    bytes: [u8; 40],
    len: usize,
}

impl Write for Scratch {
    fn write_str(&mut self, text: &str) -> core::fmt::Result {
        let end = self.len + text.len();
        match self.bytes.get_mut(self.len..end) {
            Some(slot) => {
                slot.copy_from_slice(text.as_bytes());
                self.len = end;
                Ok(())
            }
            None => Err(core::fmt::Error),
        }
    }
}

/// Append `String(value)` to `out`. See `number_to_string`.
pub fn write_number(value: f64, out: &mut String) {
    if value.is_nan() {
        return out.push_str("NaN");
    }
    if value == 0.0 {
        return out.push('0');
    }
    if value.is_infinite() {
        return out.push_str(if value > 0.0 { "Infinity" } else { "-Infinity" });
    }
    let negative = value < 0.0;
    let magnitude = if negative { -value } else { value };
    if negative {
        out.push('-');
    }
    // Every integer below 2^53 is its own shortest form.
    if magnitude < 9_007_199_254_740_992.0 && (magnitude as u64) as f64 == magnitude {
        let mut rest = magnitude as u64;
        let mut reversed = [0u8; 20];
        let mut count = 0;
        while rest > 0 {
            reversed[count] = b'0' + (rest % 10) as u8;
            rest /= 10;
            count += 1;
        }
        for &digit in reversed[..count].iter().rev() {
            out.push(digit as char);
        }
        return;
    }
    // Rust's `{:e}` gives the shortest digits that read back, as ECMAScript asks.
    let mut scientific = Scratch { bytes: [0; 40], len: 0 };
    let _ = write!(scientific, "{:e}", magnitude);
    let mut shortest = [0u8; 20];
    let mut k = 0usize;
    let mut exponent: i32 = 0;
    let mut at = 0;
    while at < scientific.len {
        let c = scientific.bytes[at];
        at += 1;
        if c.is_ascii_digit() && k < shortest.len() {
            shortest[k] = c;
            k += 1;
        } else if c == b'e' {
            let minus = scientific.bytes.get(at) == Some(&b'-');
            if minus {
                at += 1;
            }
            while at < scientific.len {
                exponent = exponent * 10 + i32::from(scientific.bytes[at] - b'0');
                at += 1;
            }
            if minus {
                exponent = -exponent;
            }
        }
    }
    let corrected;
    let mut digits: &str = core::str::from_utf8(&shortest[..k]).unwrap_or("0");
    if may_be_half_way(magnitude, k as i32, exponent) {
        corrected = half_to_even(magnitude, String::from(digits), exponent);
        digits = &corrected;
    }
    let k = digits.len() as i32;
    let n = exponent + 1;
    if k <= n && n <= 21 {
        out.push_str(digits);
        for _ in 0..(n - k) {
            out.push('0');
        }
    } else if 0 < n && n <= 21 {
        out.push_str(&digits[..n as usize]);
        out.push('.');
        out.push_str(&digits[n as usize..]);
    } else if -6 < n && n <= 0 {
        out.push_str("0.");
        for _ in 0..(-n) {
            out.push('0');
        }
        out.push_str(digits);
    } else {
        out.push_str(&digits[..1]);
        if k > 1 {
            out.push('.');
            out.push_str(&digits[1..]);
        }
        out.push('e');
        out.push(if n - 1 < 0 { '-' } else { '+' });
        let _ = write!(out, "{}", (n - 1).abs());
    }
}

/// Whether `magnitude` can lie exactly half way between two numbers of `k`
/// significant digits (`exponent` being the decimal exponent of its first
/// digit): only if its exact decimal expansion has one digit more than that.
/// A double is an odd integer times a power of two; with a negative power
/// 2^-f it has exactly f digits after the decimal point, the last one a 5.
/// (An integer of 2^53 or more is left to the long way.)
fn may_be_half_way(magnitude: f64, k: i32, exponent: i32) -> bool {
    let bits = magnitude.to_bits();
    let biased = ((bits >> 52) & 0x7ff) as i32;
    let fraction = bits & ((1u64 << 52) - 1);
    let (mantissa, power) = if biased == 0 { (fraction, -1074) } else { (fraction | (1u64 << 52), biased - 1075) };
    if mantissa == 0 {
        return false;
    }
    let power = power + mantissa.trailing_zeros() as i32;
    if power >= 0 {
        return true;
    }
    // Digits after the point in the shortest form are k - 1 - exponent.
    -power == k - exponent
}

/// The digits of `mantissa`e`exponent`, without the point.
fn digits_of(formatted: &str) -> (String, i32) {
    let (mantissa, exponent) = formatted.split_once('e').unwrap_or((formatted, "0"));
    (mantissa.chars().filter(|c| c.is_ascii_digit()).collect(), exponent.parse().unwrap_or(0))
}

/// Where the number lies exactly half way between two shortest candidates,
/// ECMAScript takes the even one and Rust the upper one: 18.2450103759765625
/// is `18.245010375976562` in JavaScript. `digits` are Rust's.
fn half_to_even(magnitude: f64, digits: String, exponent: i32) -> String {
    let k = digits.len();
    // A quick look first: one more digit, a 5, then nothing.
    let (near, near_exponent) = digits_of(&format!("{:.*e}", k + 3, magnitude));
    if near_exponent != exponent || near.len() != k + 4 || !near[k..].starts_with("5000") {
        return digits;
    }
    // Then the whole expansion: a double has at most 767 significant digits.
    let (exact, _) = digits_of(&format!("{:.*e}", 780, magnitude));
    if exact.len() <= k + 1 || exact.as_bytes()[k] != b'5' || exact.bytes().skip(k + 1).any(|d| d != b'0') {
        return digits;
    }
    let down = &exact[..k];
    let other = if digits == down {
        // Rust kept the lower candidate; the other is one more in the last place.
        let mut up: Vec<u8> = down.bytes().collect();
        let mut at = k;
        loop {
            if at == 0 {
                return digits;
            }
            at -= 1;
            if up[at] == b'9' {
                up[at] = b'0';
            } else {
                up[at] += 1;
                break;
            }
        }
        match String::from_utf8(up) {
            Ok(up) => up,
            Err(_) => return digits,
        }
    } else {
        String::from(down)
    };
    let even = |candidate: &str| candidate.bytes().last().is_some_and(|d| (d - b'0') % 2 == 0);
    if even(&digits) || !even(&other) {
        return digits;
    }
    // Only if it reads back as the same number.
    let spelled = format!("{}.{}e{}", &other[..1], &other[1..], exponent);
    match spelled.parse::<f64>() {
        Ok(back) if back == magnitude => other,
        _ => digits,
    }
}

// ── JSON.stringify ───────────────────────────────────────────────────

/// `JSON.stringify(value)`. See `Json::stringify`.
pub fn stringify(value: &Json) -> String {
    value.stringify()
}

/// `JSON.stringify(value)` where `value` may be `undefined` (a missing
/// member): the text `undefined`, as a template string shows it.
pub fn stringify_or_undefined(value: Option<&Json>) -> String {
    match value {
        Some(v) => v.stringify(),
        None => String::from("undefined"),
    }
}

/// `JSON.stringify(text)`: the string literal, escaped as ECMAScript escapes it.
pub fn quote(text: &str) -> String {
    let mut out = String::with_capacity(text.len() + 2);
    write_quoted(text, &mut out);
    out
}

/// Append `JSON.stringify(text)` to `out`.
pub fn write_quoted(text: &str, out: &mut String) {
    out.push('"');
    let mut from = 0;
    for (i, b) in text.bytes().enumerate() {
        let escape: Option<&str> = match b {
            b'"' => Some("\\\""),
            b'\\' => Some("\\\\"),
            0x08 => Some("\\b"),
            0x0c => Some("\\f"),
            b'\n' => Some("\\n"),
            b'\r' => Some("\\r"),
            b'\t' => Some("\\t"),
            _ => None,
        };
        if escape.is_none() && b >= 0x20 {
            continue;
        }
        out.push_str(&text[from..i]);
        match escape {
            Some(e) => out.push_str(e),
            None => {
                let _ = write!(out, "\\u{:04x}", b);
            }
        }
        from = i + 1;
    }
    out.push_str(&text[from..]);
    out.push('"');
}

#[derive(Clone, Copy)]
enum NonFinite {
    /// `null`, as `JSON.stringify` writes NaN and the infinities.
    Null,
    /// `1e999` / `-1e999` for the infinities (and `-0` for negative zero).
    Overflow,
}

fn write_json_number(n: f64, out: &mut String, non_finite: NonFinite) {
    if n.is_finite() {
        if n == 0.0 && n.is_sign_negative() && matches!(non_finite, NonFinite::Overflow) {
            out.push('-');
        }
        write_number(n, out);
    } else {
        match non_finite {
            NonFinite::Overflow if n.is_infinite() => out.push_str(if n > 0.0 { "1e999" } else { "-1e999" }),
            _ => out.push_str("null"),
        }
    }
}

fn write_json(value: &Json, out: &mut String, non_finite: NonFinite) {
    match value {
        Json::Null => out.push_str("null"),
        Json::Bool(b) => out.push_str(if *b { "true" } else { "false" }),
        Json::Num(n) => write_json_number(*n, out, non_finite),
        Json::Str(s) => write_quoted(s, out),
        Json::Arr(items) => {
            out.push('[');
            for (i, item) in items.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                write_json(item, out, non_finite);
            }
            out.push(']');
        }
        Json::Obj(entries) => {
            out.push('{');
            for (i, (key, member)) in entries.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                write_quoted(key, out);
                out.push(':');
                write_json(member, out, non_finite);
            }
            out.push('}');
        }
    }
}

fn push_indent(out: &mut String, indent: usize, level: usize) {
    for _ in 0..indent * level {
        out.push(' ');
    }
}

fn write_pretty(value: &Json, indent: usize, level: usize, out: &mut String) {
    match value {
        Json::Arr(items) if !items.is_empty() => {
            out.push_str("[\n");
            for (i, item) in items.iter().enumerate() {
                if i > 0 {
                    out.push_str(",\n");
                }
                push_indent(out, indent, level + 1);
                write_pretty(item, indent, level + 1, out);
            }
            out.push('\n');
            push_indent(out, indent, level);
            out.push(']');
        }
        Json::Obj(entries) if !entries.is_empty() => {
            out.push_str("{\n");
            for (i, (key, member)) in entries.iter().enumerate() {
                if i > 0 {
                    out.push_str(",\n");
                }
                push_indent(out, indent, level + 1);
                write_quoted(key, out);
                out.push_str(": ");
                write_pretty(member, indent, level + 1, out);
            }
            out.push('\n');
            push_indent(out, indent, level);
            out.push('}');
        }
        other => write_json(other, out, NonFinite::Null),
    }
}

// ── JSON.parse ───────────────────────────────────────────────────────

/// The deepest nesting of arrays and objects `parse` accepts. Twice the
/// TypeScript reader's default limit for a JSON part (`maxJsonDepth`, 256).
pub const MAX_DEPTH: usize = 512;

/// Why `parse` refused a text.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ParseError {
    /// This crate's own wording: `JSON.parse`'s message is each JavaScript
    /// engine's own, and is not reproduced.
    pub message: String,
    /// Byte offset in the text.
    pub offset: usize,
    /// The text may be valid JSON, but nests deeper than `MAX_DEPTH`.
    pub too_deep: bool,
}

impl core::fmt::Display for ParseError {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.write_str(&self.message)
    }
}

/// What `parse` could not keep exactly.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct ParseNotes {
    /// A string held an unpaired surrogate escape (`"\ud800"`), which a
    /// JavaScript string keeps and a Rust `String` cannot: it is U+FFFD here.
    pub lone_surrogate: bool,
}

/// `JSON.parse(text)`: the same texts accepted and refused (ECMA-404, only
/// space, tab, line feed and carriage return as white space). `1e999` is the
/// infinity, as in JavaScript. See the module comment for key order, and
/// `parse_with_notes` to learn of an unpaired surrogate.
pub fn parse(text: &str) -> core::result::Result<Json, ParseError> {
    let mut notes = ParseNotes::default();
    parse_with_notes(text, &mut notes)
}

/// As `parse`; `notes` says what was not kept exactly.
pub fn parse_with_notes(text: &str, notes: &mut ParseNotes) -> core::result::Result<Json, ParseError> {
    let mut p = Parser { text, s: text.as_bytes(), i: 0, depth: 0, lone_surrogates: 0 };
    p.white_space();
    let value = p.value()?;
    p.white_space();
    if p.i != p.s.len() {
        return Err(p.error("Unexpected non-whitespace character after JSON"));
    }
    if p.lone_surrogates > 0 {
        notes.lone_surrogate = true;
    }
    Ok(value)
}

struct Parser<'a> {
    text: &'a str,
    s: &'a [u8],
    i: usize,
    depth: usize,
    /// Unpaired surrogates in the strings of the value so far: those of a
    /// member that a later member of the same name replaced are not counted.
    lone_surrogates: usize,
}

type Parsed<T> = core::result::Result<T, ParseError>;

impl<'a> Parser<'a> {
    fn error(&self, what: &str) -> ParseError {
        ParseError { message: format!("{} in JSON at byte {}", what, self.i), offset: self.i, too_deep: false }
    }
    fn peek(&self) -> Option<u8> {
        self.s.get(self.i).copied()
    }
    fn white_space(&mut self) {
        while let Some(b' ' | b'\t' | b'\n' | b'\r') = self.peek() {
            self.i += 1;
        }
    }
    fn literal(&mut self, word: &str, value: Json) -> Parsed<Json> {
        if self.s[self.i..].starts_with(word.as_bytes()) {
            self.i += word.len();
            Ok(value)
        } else {
            Err(self.error("Unexpected token"))
        }
    }
    fn enter(&mut self) -> Parsed<()> {
        self.depth += 1;
        if self.depth > MAX_DEPTH {
            return Err(ParseError {
                message: format!("JSON nests deeper than {} levels at byte {}", MAX_DEPTH, self.i),
                offset: self.i,
                too_deep: true,
            });
        }
        Ok(())
    }

    fn value(&mut self) -> Parsed<Json> {
        match self.peek() {
            None => Err(self.error("Unexpected end of input")),
            Some(b'n') => self.literal("null", Json::Null),
            Some(b't') => self.literal("true", Json::Bool(true)),
            Some(b'f') => self.literal("false", Json::Bool(false)),
            Some(b'"') => self.string().map(Json::Str),
            Some(b'[') => {
                self.enter()?;
                self.i += 1;
                let mut items = Vec::new();
                self.white_space();
                if self.peek() == Some(b']') {
                    self.i += 1;
                } else {
                    loop {
                        self.white_space();
                        items.push(self.value()?);
                        self.white_space();
                        match self.peek() {
                            Some(b',') => self.i += 1,
                            Some(b']') => {
                                self.i += 1;
                                break;
                            }
                            None => return Err(self.error("Unexpected end of input")),
                            Some(_) => return Err(self.error("Expected ',' or ']' after array element")),
                        }
                    }
                }
                self.depth -= 1;
                Ok(Json::Arr(items))
            }
            Some(b'{') => {
                self.enter()?;
                self.i += 1;
                let mut entries: Vec<(String, Json)> = Vec::new();
                // Members whose value holds unpaired surrogates, and how many.
                let mut lossy: Vec<(usize, usize)> = Vec::new();
                self.white_space();
                if self.peek() == Some(b'}') {
                    self.i += 1;
                } else {
                    loop {
                        self.white_space();
                        match self.peek() {
                            Some(b'"') => {}
                            None => return Err(self.error("Unexpected end of input")),
                            Some(_) => return Err(self.error("Expected double-quoted property name")),
                        }
                        let key = self.string()?;
                        self.white_space();
                        match self.peek() {
                            Some(b':') => self.i += 1,
                            None => return Err(self.error("Unexpected end of input")),
                            Some(_) => return Err(self.error("Expected ':' after property name")),
                        }
                        self.white_space();
                        let before = self.lone_surrogates;
                        let member = self.value()?;
                        if self.lone_surrogates > before {
                            lossy.push((entries.len(), self.lone_surrogates - before));
                        }
                        entries.push((key, member));
                        self.white_space();
                        match self.peek() {
                            Some(b',') => self.i += 1,
                            Some(b'}') => {
                                self.i += 1;
                                break;
                            }
                            None => return Err(self.error("Unexpected end of input")),
                            Some(_) => return Err(self.error("Expected ',' or '}' after property value")),
                        }
                    }
                }
                self.depth -= 1;
                // A value a repeated key replaces is gone, and its surrogates with it.
                for (index, count) in lossy {
                    if entries[index + 1..].iter().any(|(key, _)| *key == entries[index].0) {
                        self.lone_surrogates -= count;
                    }
                }
                Ok(Json::Obj(js_ordered(entries)))
            }
            Some(b'-' | b'0'..=b'9') => self.number(),
            Some(_) => Err(self.error("Unexpected token")),
        }
    }

    fn digits(&mut self) -> usize {
        let start = self.i;
        while let Some(b'0'..=b'9') = self.peek() {
            self.i += 1;
        }
        self.i - start
    }

    fn number(&mut self) -> Parsed<Json> {
        let start = self.i;
        if self.peek() == Some(b'-') {
            self.i += 1;
        }
        let int_start = self.i;
        let int_digits = self.digits();
        if int_digits == 0 {
            return Err(self.error("No number after minus sign"));
        }
        if self.s[int_start] == b'0' && int_digits > 1 {
            self.i = int_start + 1;
            return Err(self.error("Unexpected number"));
        }
        if self.peek() == Some(b'.') {
            self.i += 1;
            if self.digits() == 0 {
                return Err(self.error("Unterminated fractional number"));
            }
        }
        if let Some(b'e' | b'E') = self.peek() {
            self.i += 1;
            if let Some(b'+' | b'-') = self.peek() {
                self.i += 1;
            }
            if self.digits() == 0 {
                return Err(self.error("Exponent part is missing a number"));
            }
        }
        // A plain integer of at most 15 digits is exact as it stands.
        if self.i - int_start == int_digits && int_digits <= 15 {
            let magnitude = self.s[int_start..self.i].iter().fold(0u64, |v, d| v * 10 + u64::from(d - b'0')) as f64;
            return Ok(Json::Num(if start == int_start { magnitude } else { -magnitude }));
        }
        match self.text[start..self.i].parse::<f64>() {
            Ok(n) => Ok(Json::Num(n)),
            Err(_) => Err(self.error("Unexpected number")),
        }
    }

    fn hex4(&mut self) -> Parsed<u32> {
        let mut v: u32 = 0;
        for _ in 0..4 {
            let digit = match self.peek() {
                Some(c @ b'0'..=b'9') => u32::from(c - b'0'),
                Some(c @ b'a'..=b'f') => u32::from(c - b'a') + 10,
                Some(c @ b'A'..=b'F') => u32::from(c - b'A') + 10,
                None => return Err(self.error("Unterminated string")),
                Some(_) => return Err(self.error("Bad Unicode escape")),
            };
            v = v * 16 + digit;
            self.i += 1;
        }
        Ok(v)
    }

    /// The string whose opening quote is at `self.i`.
    fn string(&mut self) -> Parsed<String> {
        self.i += 1;
        let mut out = String::new();
        let mut from = self.i;
        loop {
            match self.peek() {
                None => return Err(self.error("Unterminated string")),
                Some(b'"') => {
                    out.push_str(&self.text[from..self.i]);
                    self.i += 1;
                    return Ok(out);
                }
                Some(b'\\') => {
                    out.push_str(&self.text[from..self.i]);
                    self.i += 1;
                    let escape = match self.peek() {
                        None => return Err(self.error("Unterminated string")),
                        Some(e) => e,
                    };
                    self.i += 1;
                    match escape {
                        b'"' => out.push('"'),
                        b'\\' => out.push('\\'),
                        b'/' => out.push('/'),
                        b'b' => out.push('\u{8}'),
                        b'f' => out.push('\u{c}'),
                        b'n' => out.push('\n'),
                        b'r' => out.push('\r'),
                        b't' => out.push('\t'),
                        b'u' => {
                            let unit = self.hex4()?;
                            self.unit(unit, &mut out)?;
                        }
                        _ => {
                            self.i -= 1;
                            return Err(self.error("Bad escaped character"));
                        }
                    }
                    from = self.i;
                }
                Some(c) if c < 0x20 => return Err(self.error("Bad control character in string literal")),
                Some(_) => self.i += 1,
            }
        }
    }

    /// Append the UTF-16 code unit a `\u` escape gave, pairing a high
    /// surrogate with a low one that follows it.
    fn unit(&mut self, unit: u32, out: &mut String) -> Parsed<()> {
        if (0xd800..=0xdbff).contains(&unit) {
            if self.s[self.i..].starts_with(b"\\u") {
                let back = self.i;
                self.i += 2;
                let low = self.hex4()?;
                if (0xdc00..=0xdfff).contains(&low) {
                    let cp = 0x10000 + ((unit - 0xd800) << 10) + (low - 0xdc00);
                    out.push(char::from_u32(cp).unwrap_or('\u{fffd}'));
                    return Ok(());
                }
                // Not its pair: read it again as an escape of its own.
                self.i = back;
            }
            self.lone_surrogates += 1;
            out.push('\u{fffd}');
        } else if (0xdc00..=0xdfff).contains(&unit) {
            self.lone_surrogates += 1;
            out.push('\u{fffd}');
        } else {
            out.push(char::from_u32(unit).unwrap_or('\u{fffd}'));
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn numbers_print_as_ecmascript_prints_them() {
        let cases: &[(f64, &str)] = &[
            (0.0, "0"),
            (-0.0, "0"),
            (1.0, "1"),
            (-1.5, "-1.5"),
            (0.1, "0.1"),
            (1e21, "1e+21"),
            (1e20, "100000000000000000000"),
            (123456789012345680000.0, "123456789012345680000"),
            (1.5e-7, "1.5e-7"),
            (0.000001, "0.000001"),
            (0.0000001, "1e-7"),
            (5e-324, "5e-324"),
            (1.7976931348623157e308, "1.7976931348623157e+308"),
            (0.30000000000000004, "0.30000000000000004"),
            (9007199254740993.0, "9007199254740992"),
            (1152921504606846976.0, "1152921504606847000"),
            (4.35, "4.35"),
            (2.5e-5, "0.000025"),
            (18.2450103759765625, "18.245010375976562"),
            (5e-324, "5e-324"),
            (0.5, "0.5"),
            (1.5, "1.5"),
            (2.5, "2.5"),
            (9.5, "9.5"),
            (1e23, "1e+23"),
            (8.41e21, "8.41e+21"),
            (2f64.powi(-24), "5.960464477539063e-8"),
            (2f64.powi(-25), "2.9802322387695312e-8"),
        ];
        for (n, text) in cases {
            assert_eq!(number_to_string(*n), *text);
        }
        assert_eq!(number_to_string(f64::NAN), "NaN");
        assert_eq!(number_to_string(f64::NEG_INFINITY), "-Infinity");
    }

    #[test]
    fn parse_orders_keys_as_javascript_does() {
        let v = parse(r#"{"b":1,"2":2,"a":3,"1":4,"b":5,"__proto__":6}"#).unwrap();
        assert_eq!(v.stringify(), r#"{"1":4,"2":2,"b":5,"a":3,"__proto__":6}"#);
        let mut o = Json::object();
        o.set("z", Json::Null);
        o.set("10", Json::Null);
        o.set("9", Json::Null);
        o.set("z", Json::Bool(true));
        o.set("01", Json::Null);
        assert_eq!(o.stringify(), r#"{"9":null,"10":null,"z":true,"01":null}"#);
    }

    #[test]
    fn parse_accepts_and_refuses_what_json_parse_does() {
        for good in ["0", "-0", "1e5", "1E+5", "[ ]", "{ }", "\"\\u00e9\\ud83d\\ude00\"", " [1 , {\"a\" : null}] ", "1e999", "\"\u{7f}\u{2028}\""] {
            assert!(parse(good).is_ok(), "{}", good);
        }
        for bad in ["", "01", "1.", ".5", "+1", "1e", "[1,]", "{\"a\":1,}", "{a:1}", "'a'", "\"\t\"", "\"\\x\"", "\"\\u12\"", "nul", "1 2", "[", "\u{a0}1", "NaN", "-", "\"abc"] {
            assert!(parse(bad).is_err(), "{}", bad);
        }
        let mut notes = ParseNotes::default();
        assert_eq!(parse_with_notes("\"a\\ud800b\\udc00\\ud83d\\u0041\"", &mut notes).unwrap(), Json::string("a\u{fffd}b\u{fffd}\u{fffd}A"));
        assert!(notes.lone_surrogate);
        // A member that a later one of the same name replaces takes its surrogates with it.
        for (text, lossy) in [
            (r#"{"a":"\ud800","a":1}"#, false),
            (r#"{"a":1,"a":"\ud800"}"#, true),
            (r#"{"a":{"b":["\ud800"],"b":2,"c":"\udc00"},"x":0,"a":3}"#, false),
            (r#"{"a":{"b":["\ud800"],"b":2,"c":"\udc00"}}"#, true),
            (r#"{"\ud800":1,"\ud800":2}"#, true),
        ] {
            let mut notes = ParseNotes::default();
            parse_with_notes(text, &mut notes).unwrap();
            assert_eq!(notes.lone_surrogate, lossy, "{}", text);
        }
        let deep = "[".repeat(MAX_DEPTH + 1);
        assert!(parse(&deep).unwrap_err().too_deep);
        assert_eq!(parse("1e999").unwrap(), Json::Num(f64::INFINITY));
        assert_eq!(parse("-1e999").unwrap().stringify_lossless(), "-1e999");
        assert_eq!(parse("[-0,0,-0.0e5]").unwrap().stringify_lossless(), "[-0,0,-0]");
        assert_eq!(parse("[-0]").unwrap().stringify(), "[0]");
    }

    #[test]
    fn stringify_matches_json_stringify() {
        let v = parse(r#"{"a":[1,2.5,{"b":"x\n\u0001\"\\"}],"c":{},"d":[],"e":null,"f":true}"#).unwrap();
        assert_eq!(v.stringify(), r#"{"a":[1,2.5,{"b":"x\n\u0001\"\\"}],"c":{},"d":[],"e":null,"f":true}"#);
        assert_eq!(
            v.stringify_pretty(2),
            "{\n  \"a\": [\n    1,\n    2.5,\n    {\n      \"b\": \"x\\n\\u0001\\\"\\\\\"\n    }\n  ],\n  \"c\": {},\n  \"d\": [],\n  \"e\": null,\n  \"f\": true\n}"
        );
        assert_eq!(Json::Num(f64::NAN).stringify(), "null");
    }
}
