// SPDX-License-Identifier: Apache-2.0
//! `stitch-program.ts`: helpers over stitch programs (SPEC.md §5). They read
//! programs leniently: an op they do not know is skipped (counted under its
//! own name by `count_ops`) and copied unchanged by the functions that return
//! programs.
//!
//! A program is the JSON value a file holds, as in the TypeScript, which is
//! handed whatever a file held. Where JavaScript would throw a `TypeError` (a
//! program that is `null`, `ops` that cannot be iterated, a `null` op) these
//! return an error of kind `Type`; its message is not the engine's.

use alloc::format;
use alloc::string::String;
use alloc::vec::Vec;

use crate::errors::{OefError, Result};
use crate::json::{number_to_string, set_member, stringify, Json};
use crate::path_data::number::decimal_to_number;

/// `[a, b, c, d, e, f]` in SVG matrix order (SPEC.md §4.3).
pub type Transform = [f64; 6];

/// `[minX, minY, maxX, maxY]`.
pub type Bounds = [f64; 4];

/// `[1, 0, 0, 1, 0, 0]`.
pub const IDENTITY_TRANSFORM: Transform = [1.0, 0.0, 0.0, 1.0, 0.0, 0.0];

// ── Transforms ───────────────────────────────────────────────────────

/// Map a point through `[a, b, c, d, e, f]` (SPEC.md §4.3).
pub fn apply_transform(m: &Transform, x: f64, y: f64) -> (f64, f64) {
    (m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5])
}

/// The transform that applies `inner` first, then `outer` (`outer × inner`).
pub fn compose_transforms(outer: &Transform, inner: &Transform) -> Transform {
    let [a1, b1, c1, d1, e1, f1] = *outer;
    let [a2, b2, c2, d2, e2, f2] = *inner;
    [a1 * a2 + c1 * b2, b1 * a2 + d1 * b2, a1 * c2 + c1 * d2, b1 * c2 + d1 * d2, a1 * e2 + c1 * f2 + e1, b1 * e2 + d1 * f2 + f1]
}

// ── JavaScript's view of a JSON value ────────────────────────────────

/// `Boolean(value)`.
fn truthy(value: Option<&Json>) -> bool {
    match value {
        None | Some(Json::Null) => false,
        Some(Json::Bool(b)) => *b,
        Some(Json::Num(n)) => *n != 0.0 && !n.is_nan(),
        Some(Json::Str(s)) => !s.is_empty(),
        Some(Json::Arr(_) | Json::Obj(_)) => true,
    }
}

/// `String(value)`.
pub(crate) fn to_js_string(value: &Json) -> String {
    match value {
        Json::Null => String::from("null"),
        Json::Bool(b) => String::from(if *b { "true" } else { "false" }),
        Json::Num(n) => number_to_string(*n),
        Json::Str(s) => s.clone(),
        Json::Arr(items) => {
            // `Array.prototype.join`: `null` is the empty string.
            let mut out = String::new();
            for (i, item) in items.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                if !item.is_null() {
                    out.push_str(&to_js_string(item));
                }
            }
            out
        }
        Json::Obj(_) => String::from("[object Object]"),
    }
}

fn is_js_space(c: char) -> bool {
    matches!(
        c,
        '\u{9}'..='\u{d}' | ' ' | '\u{a0}' | '\u{1680}' | '\u{2000}'..='\u{200a}' | '\u{2028}' | '\u{2029}' | '\u{202f}' | '\u{205f}' | '\u{3000}' | '\u{feff}'
    )
}

/// The value of digits in a radix that is a power of two, rounded to the
/// nearest double.
fn power_of_two_literal(digits: &str, bits_per_digit: u32) -> f64 {
    let mut mantissa: u64 = 0;
    let mut dropped: u32 = 0;
    let mut sticky = false;
    for c in digits.chars() {
        let digit = match c.to_digit(1 << bits_per_digit) {
            Some(d) => d,
            None => return f64::NAN,
        };
        for shift in (0..bits_per_digit).rev() {
            let bit = (digit >> shift) & 1;
            if mantissa >> 63 == 0 {
                mantissa = (mantissa << 1) | bit as u64;
            } else {
                dropped = dropped.saturating_add(1);
                sticky |= bit != 0;
            }
        }
    }
    if sticky {
        mantissa |= 1;
    }
    let mut value = mantissa as f64;
    let mut left = dropped;
    while left > 0 && value.is_finite() {
        value *= 2.0;
        left -= 1;
    }
    value
}

/// `Number(text)` (ECMAScript StringToNumber).
fn string_to_number(text: &str) -> f64 {
    let t = text.trim_matches(is_js_space);
    if t.is_empty() {
        return 0.0;
    }
    let b = t.as_bytes();
    if b.len() > 2 && b[0] == b'0' {
        let bits = match b[1] {
            b'x' | b'X' => 4,
            b'o' | b'O' => 3,
            b'b' | b'B' => 1,
            _ => 0,
        };
        if bits != 0 {
            return power_of_two_literal(&t[2..], bits);
        }
    }
    let (negative, rest) = match b[0] {
        b'-' => (true, &t[1..]),
        b'+' => (false, &t[1..]),
        _ => (false, t),
    };
    if rest == "Infinity" {
        return if negative { f64::NEG_INFINITY } else { f64::INFINITY };
    }
    let r = rest.as_bytes();
    let digits = |from: usize| -> usize {
        let mut p = from;
        while r.get(p).is_some_and(u8::is_ascii_digit) {
            p += 1;
        }
        p
    };
    let int_to = digits(0);
    let (mut frac_from, mut frac_to) = (int_to, int_to);
    let mut p = int_to;
    if r.get(p) == Some(&b'.') {
        frac_from = p + 1;
        frac_to = digits(frac_from);
        p = frac_to;
    }
    if int_to == 0 && frac_to == frac_from {
        return f64::NAN;
    }
    let mut exponent: Option<(bool, &str)> = None;
    if matches!(r.get(p), Some(b'e' | b'E')) {
        let mut q = p + 1;
        let mut exp_negative = false;
        if matches!(r.get(q), Some(b'+' | b'-')) {
            exp_negative = r[q] == b'-';
            q += 1;
        }
        let exp_to = digits(q);
        if exp_to == q {
            return f64::NAN;
        }
        exponent = Some((exp_negative, &rest[q..exp_to]));
        p = exp_to;
    }
    if p != r.len() {
        return f64::NAN;
    }
    decimal_to_number(negative, &rest[..int_to], &rest[frac_from..frac_to], exponent)
}

/// `Number(value)`.
pub(crate) fn to_number(value: Option<&Json>) -> f64 {
    match value {
        None => f64::NAN,
        Some(Json::Null) => 0.0,
        Some(Json::Bool(b)) => {
            if *b {
                1.0
            } else {
                0.0
            }
        }
        Some(Json::Num(n)) => *n,
        Some(Json::Str(s)) => string_to_number(s),
        Some(v @ Json::Arr(_)) => string_to_number(&to_js_string(v)),
        Some(Json::Obj(_)) => f64::NAN,
    }
}

fn not_iterable(what: &str) -> OefError {
    OefError::type_error(format!("{} is not iterable", what))
}

fn null_read(what: &str, member: &str) -> OefError {
    OefError::type_error(format!("Cannot read properties of {} (reading '{}')", what, member))
}

/// `program.ops`: an error where reading it throws.
fn ops_member(program: &Json) -> Result<Option<&Json>> {
    match program {
        Json::Null => Err(null_read("null", "ops")),
        _ => Ok(program.get("ops")),
    }
}

/// One element of `ops` as a loop sees it.
enum Op<'a> {
    /// An element of an array.
    Value(&'a Json),
    /// One character of `ops` that is a string: it has no members.
    Char(char),
}

impl<'a> Op<'a> {
    /// `op.op`: an error for an op that is `null`.
    fn name(&self) -> Result<Option<&'a Json>> {
        match self {
            Op::Value(Json::Null) => Err(null_read("null", "op")),
            Op::Value(v) => Ok(v.get("op")),
            Op::Char(_) => Ok(None),
        }
    }
    fn member(&self, key: &str) -> Option<&'a Json> {
        match self {
            Op::Value(v) => v.get(key),
            Op::Char(_) => None,
        }
    }
    /// `pointsOf(op)`: the `xy` of a `stitch`, `jump` or `sequin` op.
    fn points(&self) -> Result<Option<(&'a str, &'a [Json])>> {
        let name = match self.name()? {
            Some(Json::Str(name)) if matches!(name.as_str(), "stitch" | "jump" | "sequin") => name.as_str(),
            _ => return Ok(None),
        };
        Ok(match self.member("xy") {
            Some(Json::Arr(xy)) => Some((name, xy.as_slice())),
            _ => None,
        })
    }
    fn to_json(&self) -> Json {
        match self {
            Op::Value(v) => (*v).clone(),
            Op::Char(c) => Json::Str(String::from(*c)),
        }
    }
}

/// `for (const op of program.ops)`.
fn iterate_ops(program: &Json) -> Result<Vec<Op<'_>>> {
    match ops_member(program)? {
        Some(Json::Arr(items)) => Ok(items.iter().map(Op::Value).collect()),
        Some(Json::Str(text)) => Ok(text.chars().map(Op::Char).collect()),
        _ => Err(not_iterable("program.ops")),
    }
}

// ── Reading ──────────────────────────────────────────────────────────

/// One needle position (`OefNeedlePoint`).
#[derive(Clone, Debug, PartialEq)]
pub struct NeedlePoint {
    /// `"stitch"`, `"jump"` or `"sequin"`.
    pub kind: &'static str,
    /// The coordinates. One that is not a number in the file is NaN here (the
    /// TypeScript yields whatever the file held).
    pub x: f64,
    pub y: f64,
    /// The current thread: the last `color` op's, or the one given before any.
    pub thread: Option<String>,
    /// Index of the op in `program.ops`.
    pub op_index: usize,
    /// Index of the point within the op.
    pub point_index: usize,
    /// A `trim` op came after the previous point.
    pub after_trim: bool,
    /// Sequin size, for `sequin` points that set one.
    pub size: Option<f64>,
}

fn coordinate(value: &Json) -> f64 {
    match value {
        Json::Num(n) => *n,
        _ => f64::NAN,
    }
}

/// Every needle position in sewing order: each penetration (`stitch`,
/// `sequin`) and each move (`jump`), with the thread in effect. `thread` is
/// the owner's thread, for programs that do not start with a `color` op.
pub fn iterate_program(program: &Json, thread: Option<&str>) -> Result<Vec<NeedlePoint>> {
    // The TypeScript walks `ops` by index up to `ops.length`: nothing for a
    // value with no length, a string's characters are not ops, and an object
    // with a `length` is read at "0", "1", … (a TypeError at the first it lacks).
    let ops: Vec<&Json> = match ops_member(program)? {
        None => return Err(null_read("undefined", "length")),
        Some(Json::Null) => return Err(null_read("null", "length")),
        Some(Json::Arr(items)) => items.iter().collect(),
        Some(like @ Json::Obj(_)) => {
            let length = to_number(like.get("length"));
            let mut items = Vec::new();
            while (items.len() as f64) < length {
                match like.get(&format!("{}", items.len())) {
                    Some(item) => items.push(item),
                    None => return Err(null_read("undefined", "op")),
                }
            }
            items
        }
        Some(_) => Vec::new(),
    };
    let mut out: Vec<NeedlePoint> = Vec::new();
    let mut thread: Option<String> = thread.map(String::from);
    let mut after_trim = false;
    for (op_index, op) in ops.into_iter().enumerate() {
        let op = Op::Value(op);
        let name = op.name()?.and_then(Json::as_str);
        if name == Some("color") {
            if let Some(Json::Str(t)) = op.member("thread") {
                thread = Some(t.clone());
            }
            continue;
        }
        if name == Some("trim") {
            after_trim = true;
            continue;
        }
        let (kind, xy) = match op.points()? {
            Some(points) => points,
            None => continue,
        };
        let kind: &'static str = match kind {
            "stitch" => "stitch",
            "jump" => "jump",
            _ => "sequin",
        };
        let size = match (kind, op.member("size")) {
            ("sequin", Some(Json::Num(size))) => Some(*size),
            _ => None,
        };
        for (point_index, pair) in xy.chunks_exact(2).enumerate() {
            out.push(NeedlePoint {
                kind,
                x: coordinate(&pair[0]),
                y: coordinate(&pair[1]),
                thread: thread.clone(),
                op_index,
                point_index,
                after_trim,
                size,
            });
            after_trim = false;
        }
    }
    Ok(out)
}

/// The box around the program's penetrations (`stitch` and `sequin` points),
/// and its `jump` points too when `include_jumps`. `None` when there are none
/// (or, as in the TypeScript, when no x is a number below infinity).
/// Coordinates that are not numbers are not compared (the TypeScript compares
/// them as JavaScript compares mixed values).
pub fn program_bounds(program: &Json, include_jumps: bool) -> Result<Option<Bounds>> {
    let mut min_x = f64::INFINITY;
    let mut min_y = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut max_y = f64::NEG_INFINITY;
    for op in iterate_ops(program)? {
        let (kind, xy) = match op.points()? {
            Some(points) => points,
            None => continue,
        };
        if kind == "jump" && !include_jumps {
            continue;
        }
        for pair in xy.chunks_exact(2) {
            let x = coordinate(&pair[0]);
            let y = coordinate(&pair[1]);
            if x < min_x {
                min_x = x;
            }
            if x > max_x {
                max_x = x;
            }
            if y < min_y {
                min_y = y;
            }
            if y > max_y {
                max_y = y;
            }
        }
    }
    Ok(if min_x == f64::INFINITY { None } else { Some([min_x, min_y, max_x, max_y]) })
}

/// Needle penetrations: the points of every `stitch` and `sequin` op.
pub fn count_penetrations(program: &Json) -> Result<usize> {
    let mut n = 0;
    for op in iterate_ops(program)? {
        if let Some((kind, xy)) = op.points()? {
            if kind != "jump" {
                n += xy.len() >> 1;
            }
        }
    }
    Ok(n)
}

/// The members every JavaScript object inherits, and the name of the function
/// each one is.
const INHERITED: &[(&str, &str)] = &[
    ("constructor", "Object"),
    ("toString", "toString"),
    ("toLocaleString", "toLocaleString"),
    ("valueOf", "valueOf"),
    ("hasOwnProperty", "hasOwnProperty"),
    ("isPrototypeOf", "isPrototypeOf"),
    ("propertyIsEnumerable", "propertyIsEnumerable"),
    ("__defineGetter__", "__defineGetter__"),
    ("__defineSetter__", "__defineSetter__"),
    ("__lookupGetter__", "__lookupGetter__"),
    ("__lookupSetter__", "__lookupSetter__"),
];

/// How many ops of each kind the program has, keyed by `op` (unknown ops
/// under their own name; an op without a string `op` under `""`), as a JSON
/// object in JavaScript's member order.
///
/// The TypeScript counts in a plain object, `counts[key] = (counts[key] ?? 0) + 1`,
/// so an op named like a member every object inherits is not counted: for
/// `"toString"` and the like the "count" is the inherited function's source
/// text with a `1` appended per op (V8's text is used here), and `"__proto__"`
/// leaves no member at all. Reproduced as it is.
pub fn count_ops(program: &Json) -> Result<Json> {
    let mut counts: Vec<(String, Json)> = Vec::new();
    for op in iterate_ops(program)? {
        let key = match op.name()? {
            Some(Json::Str(name)) => name.as_str(),
            _ => "",
        };
        if key == "__proto__" {
            continue;
        }
        let next = match counts.iter().find(|(k, _)| k == key).map(|(_, v)| v) {
            Some(Json::Num(n)) => Json::Num(n + 1.0),
            Some(Json::Str(s)) => Json::Str(format!("{}1", s)),
            Some(_) => continue,
            None => match INHERITED.iter().find(|(name, _)| *name == key) {
                Some((_, function)) => Json::Str(format!("function {}() {{ [native code] }}1", function)),
                None => Json::Num(1.0),
            },
        };
        set_member(&mut counts, key, next);
    }
    Ok(Json::Obj(counts))
}

// ── Building ─────────────────────────────────────────────────────────

/// `{ ...op }` for a value that is not an op object.
fn spread(value: &Json) -> Result<Vec<(String, Json)>> {
    match value {
        Json::Obj(members) => Ok(members.clone()),
        Json::Arr(items) => Ok(items.iter().enumerate().map(|(i, item)| (format!("{}", i), item.clone())).collect()),
        Json::Str(text) => {
            // One member per UTF-16 code unit: half a surrogate pair is not a Rust string.
            if text.chars().any(|c| c.len_utf16() > 1) {
                return Err(OefError::type_error("a string with characters outside the Basic Multilingual Plane cannot be split into UTF-16 code units"));
            }
            Ok(text.chars().enumerate().map(|(i, c)| (format!("{}", i), Json::Str(String::from(c)))).collect())
        }
        Json::Null | Json::Num(_) | Json::Bool(_) => Ok(Vec::new()),
    }
}

/// A copy of the program with every `stitch`, `jump` and `sequin` point
/// mapped through `matrix`. Other members are kept, except `sourceDigest`,
/// which is dropped (the result was not generated from the owner as it is)
/// unless `keep_source_digest`. Unknown ops are copied unchanged. Sequin sizes
/// are physical and are not scaled.
///
/// A coordinate that is not a number is converted as JavaScript's arithmetic
/// converts it (`null` is 0, a string its number). An `xy` of odd length keeps
/// a last entry that is `null` (a hole in the TypeScript's array).
pub fn transform_program(program: &Json, matrix: &Transform, keep_source_digest: bool) -> Result<Json> {
    let [a, b, c, d, e, f] = *matrix;
    let ops = match ops_member(program)? {
        Some(Json::Arr(ops)) => ops,
        _ => return Err(OefError::type_error("program.ops.map is not a function")),
    };
    let mut mapped_ops: Vec<Json> = Vec::with_capacity(ops.len());
    for op in ops {
        let view = Op::Value(op);
        let xy = match view.points()? {
            Some((_, xy)) => xy,
            None => {
                mapped_ops.push(Json::Obj(spread(op)?));
                continue;
            }
        };
        let mut mapped: Vec<Json> = Vec::with_capacity(xy.len());
        for pair in xy.chunks_exact(2) {
            let x = to_number(Some(&pair[0]));
            let y = to_number(Some(&pair[1]));
            mapped.push(Json::Num(a * x + c * y + e));
            mapped.push(Json::Num(b * x + d * y + f));
        }
        if xy.len() % 2 == 1 {
            mapped.push(Json::Null);
        }
        let mut members = spread(op)?;
        set_member(&mut members, "xy", Json::Arr(mapped));
        mapped_ops.push(Json::Obj(members));
    }
    let mut out = spread(program)?;
    set_member(&mut out, "ops", Json::Arr(mapped_ops));
    if !keep_source_digest {
        out.retain(|(key, _)| key != "sourceDigest");
    }
    Ok(Json::Obj(out))
}

/// One run of a program in one thread (`OefColorBlock`).
#[derive(Clone, Debug, PartialEq)]
pub struct ColorBlock {
    /// The block's thread: its leading `color` op's, or `None` for ops sewn before any `color` op.
    pub thread: Option<String>,
    /// The block's ops, starting with its `color` op (when it has one).
    pub program: Json,
}

/// Split a program at every `color` op that changes the thread. A `color` op
/// to the current thread is a no-op and stays in its block. Each block keeps
/// the program's `generator`; `concat_programs` of the blocks' programs gives
/// the original ops back.
pub fn split_program_by_color(program: &Json) -> Result<Vec<ColorBlock>> {
    let generator = program.get("generator").filter(|g| truthy(Some(g)));
    let mut blocks: Vec<ColorBlock> = Vec::new();
    let mut thread: Option<String> = None;
    let mut ops: Vec<Json> = Vec::new();
    let flush = |blocks: &mut Vec<ColorBlock>, thread: &Option<String>, ops: Vec<Json>| {
        if ops.is_empty() {
            return;
        }
        let mut block = alloc::vec![(String::from("ops"), Json::Arr(ops))];
        if let Some(generator) = generator {
            block.push((String::from("generator"), generator.clone()));
        }
        blocks.push(ColorBlock { thread: thread.clone(), program: Json::Obj(block) });
    };
    for op in iterate_ops(program)? {
        if matches!(op.name()?, Some(Json::Str(name)) if name == "color") {
            if let Some(Json::Str(t)) = op.member("thread") {
                if thread.as_deref() != Some(t.as_str()) {
                    flush(&mut blocks, &thread, core::mem::take(&mut ops));
                    thread = Some(t.clone());
                }
            }
        }
        ops.push(op.to_json());
    }
    flush(&mut blocks, &thread, ops);
    Ok(blocks)
}

/// One program with every input's ops, in order. Nothing is inserted: a
/// program that does not start with a `color` op continues in the thread
/// before it. `generator` is the one given, else the inputs' common generator
/// when they all have the same one.
pub fn concat_programs(programs: &[Json], generator: Option<&Json>) -> Result<Json> {
    let mut ops: Vec<Json> = Vec::new();
    for p in programs {
        for op in iterate_ops(p)? {
            ops.push(op.to_json());
        }
    }
    let mut out = alloc::vec![(String::from("ops"), Json::Arr(ops))];
    let mut generator = generator.filter(|g| truthy(Some(g)));
    if generator.is_none() {
        if let Some(first) = programs.first().and_then(|p| p.get("generator")).filter(|g| truthy(Some(g))) {
            let key = stringify(first);
            if programs.iter().all(|p| p.get("generator").filter(|g| truthy(Some(g))).is_some_and(|g| stringify(g) == key)) {
                generator = Some(first);
            }
        }
    }
    if let Some(generator) = generator {
        out.push((String::from("generator"), generator.clone()));
    }
    Ok(Json::Obj(out))
}
