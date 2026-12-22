// SPDX-License-Identifier: Apache-2.0
//! `packed.ts`: packed stitch programs (SPEC.md §5.5).
//!
//! A packed program keeps its members in the JSON but moves its `ops` into a
//! binary part as a stream of records: a tag byte, then for point ops a count
//! and zigzag-delta LEB128 points, for `color` the thread's index. The
//! in-memory model never holds packed programs: reading a package expands
//! them and writing one packs them, so everything else only ever sees `ops`.

use alloc::borrow::Cow;
use alloc::collections::BTreeMap;
use alloc::format;
use alloc::string::String;
use alloc::vec::Vec;

use crate::errors::{OefError, Result};
use crate::json::{number_to_string, set_member, Json};

/// Where a package writer puts packed programs (SPEC.md §2.3).
pub const PACKED_STITCHES_PATH: &str = "stitches.bin";
/// The media type of a `stitches` part.
pub const PACKED_STITCHES_MEDIA_TYPE: &str = "application/octet-stream";
/// The manifest role of a part holding packed programs.
pub const PACKED_STITCHES_ROLE: &str = "stitches";
/// A package writer leaves programs with fewer points than this inline by default.
pub const DEFAULT_PACK_MIN_POINTS: f64 = 16.0;

/// Record tags (SPEC.md §5.5).
pub mod tags {
    pub const STITCH: u8 = 0x01;
    pub const JUMP: u8 = 0x02;
    pub const SEQUIN: u8 = 0x03;
    pub const TRIM: u8 = 0x04;
    pub const STOP: u8 = 0x05;
    pub const COLOR: u8 = 0x06;
}

/// Which document a package carries (`OefPackageType`). The TypeScript's
/// walkers take anything that is not `"design"` as a font.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PackageType {
    Design,
    Font,
}

impl PackageType {
    /// `"design"` or `"font"`.
    pub fn name(self) -> &'static str {
        match self {
            PackageType::Design => "design",
            PackageType::Font => "font",
        }
    }
    /// The document part of the package (`OEF_DOCUMENT_PATH`).
    pub fn document_path(self) -> &'static str {
        match self {
            PackageType::Design => "design.json",
            PackageType::Font => "font.json",
        }
    }
    pub fn from_name(name: &str) -> Option<PackageType> {
        match name {
            "design" => Some(PackageType::Design),
            "font" => Some(PackageType::Font),
            _ => None,
        }
    }
}

// ── Integers ─────────────────────────────────────────────────────────

const INT32_MIN: f64 = -2147483648.0;
const INT32_MAX: f64 = 2147483647.0;

/// `(v | 0) === v`: a number that is a signed 32-bit integer (`-0` is one).
pub(crate) fn is_int32(v: f64) -> bool {
    (INT32_MIN..=INT32_MAX).contains(&v) && (v as i32) as f64 == v
}

#[inline]
fn zigzag(v: i32) -> u32 {
    ((v << 1) ^ (v >> 31)) as u32
}

/// ZigZag form of a signed 32-bit integer: 0, -1, 1, -2, … become 0, 1, 2, 3, …
/// A `RangeError` for a number that is not one.
pub fn zigzag_encode(v: f64) -> Result<u32> {
    if !is_int32(v) {
        return Err(OefError::range(format!("{} is not a signed 32-bit integer", number_to_string(v))));
    }
    Ok(zigzag(v as i32))
}

/// The signed 32-bit integer whose zigzag form is `u`.
#[inline]
pub fn zigzag_decode(u: u32) -> i32 {
    ((u >> 1) as i32) ^ -((u & 1) as i32)
}

/// Unsigned LEB128.
fn push_varint(out: &mut Vec<u8>, mut u: u32) {
    while u >= 0x80 {
        out.push((u & 0x7f) as u8 | 0x80);
        u >>= 7;
    }
    out.push(u as u8);
}

// ── Encoding ─────────────────────────────────────────────────────────

/// The first member of `op` other than `op` and `allowed`, in the object's own order.
fn extra_member<'a>(op: &'a [(String, Json)], allowed: Option<&str>) -> Option<&'a str> {
    op.iter().map(|(key, _)| key.as_str()).find(|key| *key != "op" && Some(*key) != allowed)
}

/// Thread ids by index, first occurrence first.
fn index_threads<S: AsRef<str>>(threads: &[Option<S>]) -> BTreeMap<&str, usize> {
    let mut index = BTreeMap::new();
    for (i, id) in threads.iter().enumerate() {
        if let Some(id) = id {
            index.entry(id.as_ref()).or_insert(i);
        }
    }
    index
}

/// Append the records for `ops` to `w`. `None` on success; otherwise why the
/// ops cannot be packed, with `w` left as it was.
fn encode_into(w: &mut Vec<u8>, ops: &[Json], thread_index: &BTreeMap<&str, usize>) -> Option<String> {
    let start = w.len();
    let problem = encode_records(w, ops, thread_index);
    if problem.is_some() {
        w.truncate(start);
    }
    problem
}

fn encode_records(w: &mut Vec<u8>, ops: &[Json], thread_index: &BTreeMap<&str, usize>) -> Option<String> {
    let mut px = 0.0f64;
    let mut py = 0.0f64;
    for (i, op) in ops.iter().enumerate() {
        let members = match op {
            Json::Obj(members) => members,
            _ => return Some(format!("op {} is not an object", i)),
        };
        let name = op.get("op");
        match name.and_then(Json::as_str) {
            Some(name @ ("stitch" | "jump" | "sequin")) => {
                if let Some(extra) = extra_member(members, Some("xy")) {
                    return Some(if name == "sequin" && extra == "size" {
                        format!("op {} (sequin) has a size", i)
                    } else {
                        format!("op {} ({}) has a member \"{}\" a packed op cannot carry", i, name, extra)
                    });
                }
                let xy = match op.get("xy") {
                    Some(Json::Arr(xy)) if xy.len() >= 2 && xy.len() % 2 == 0 => xy,
                    _ => return Some(format!("op {} ({}) does not have an even number of xy entries, at least two", i, name)),
                };
                w.push(match name {
                    "stitch" => tags::STITCH,
                    "jump" => tags::JUMP,
                    _ => tags::SEQUIN,
                });
                // A count over 32 bits cannot be reached: the array would not fit in memory.
                push_varint(w, (xy.len() >> 1) as u32);
                for pair in xy.chunks_exact(2) {
                    let (x, y) = match (int32_of(&pair[0]), int32_of(&pair[1])) {
                        (Some(x), Some(y)) => (x, y),
                        (x, _) => {
                            let bad = if x.is_some() { &pair[1] } else { &pair[0] };
                            return Some(match bad {
                                Json::Num(bad) => {
                                    format!("op {} ({}) has the coordinate {}, which is not a 32-bit integer", i, name, number_to_string(*bad))
                                }
                                _ => format!("op {} ({}) has a coordinate that is not a number", i, name),
                            });
                        }
                    };
                    let dx = x - px;
                    let dy = y - py;
                    if !(INT32_MIN..=INT32_MAX).contains(&dx) || !(INT32_MIN..=INT32_MAX).contains(&dy) {
                        return Some(format!("op {} ({}) moves further than a 32-bit delta allows", i, name));
                    }
                    push_varint(w, zigzag(dx as i32));
                    push_varint(w, zigzag(dy as i32));
                    px = x;
                    py = y;
                }
            }
            Some(name @ ("trim" | "stop")) => {
                if let Some(extra) = extra_member(members, None) {
                    return Some(if name == "stop" && (extra == "reason" || extra == "message") {
                        format!("op {} (stop) has a {}", i, extra)
                    } else {
                        format!("op {} ({}) has a member \"{}\" a packed op cannot carry", i, name, extra)
                    });
                }
                w.push(if name == "trim" { tags::TRIM } else { tags::STOP });
            }
            Some("color") => {
                if let Some(extra) = extra_member(members, Some("thread")) {
                    return Some(format!("op {} (color) has a member \"{}\" a packed op cannot carry", i, extra));
                }
                let thread = op.get("thread").and_then(Json::as_str);
                let index = match thread.and_then(|t| thread_index.get(t)) {
                    Some(index) => *index,
                    None => {
                        return Some(match thread {
                            Some(thread) => format!("op {} (color) names thread \"{}\", which is not in threads", i, thread),
                            None => format!("op {} (color) names no thread", i),
                        })
                    }
                };
                w.push(tags::COLOR);
                push_varint(w, index as u32);
            }
            Some(name) => return Some(format!("op {} is \"{}\", which this version does not define", i, name)),
            None => return Some(format!("op {} has no op name", i)),
        }
    }
    None
}

fn int32_of(value: &Json) -> Option<f64> {
    match value {
        Json::Num(v) if is_int32(*v) => Some(*v),
        _ => None,
    }
}

/// Why `ops` cannot be packed against `threads` (the document's thread ids,
/// or a font's colour layer ids, in order), or `None` when they can (SPEC.md
/// §5.5): every coordinate an integer with 32-bit deltas; no `stop` with a
/// reason or message; no `sequin` with a size; every `color` thread in
/// `threads`; no unknown ops, and no members on an op beyond the ones the
/// records hold.
pub fn packed_ops_problem<S: AsRef<str>>(ops: &[Json], threads: &[Option<S>]) -> Option<String> {
    encode_into(&mut Vec::new(), ops, &index_threads(threads))
}

/// The §5.5 record stream for `ops`. An `OefError` when they cannot be packed
/// (see `packed_ops_problem`).
pub fn encode_packed_ops<S: AsRef<str>>(ops: &[Json], threads: &[Option<S>]) -> Result<Vec<u8>> {
    let mut w = Vec::new();
    match encode_into(&mut w, ops, &index_threads(threads)) {
        Some(problem) => Err(OefError::oef(format!("These ops cannot be packed: {}", problem))),
        None => Ok(w),
    }
}

// ── Decoding ─────────────────────────────────────────────────────────

struct Records<'a> {
    bytes: &'a [u8],
    pos: usize,
    end: usize,
    /// Added to every byte position in a message.
    base: usize,
}

impl Records<'_> {
    fn truncated(&self, record_at: usize) -> OefError {
        OefError::oef(format!("the record at byte {} runs past the end of the program (offset + length)", record_at + self.base))
    }

    fn byte(&mut self, record_at: usize) -> Result<u8> {
        if self.pos >= self.end {
            return Err(self.truncated(record_at));
        }
        let b = self.bytes[self.pos];
        self.pos += 1;
        Ok(b)
    }

    /// An unsigned LEB128 varint of at most 5 bytes and 32 bits.
    fn varint(&mut self, record_at: usize) -> Result<u32> {
        let mut b = self.byte(record_at)?;
        if b < 0x80 {
            return Ok(b as u32);
        }
        let mut v = (b & 0x7f) as u32;
        let mut shift = 7;
        while shift < 28 {
            b = self.byte(record_at)?;
            v |= ((b & 0x7f) as u32) << shift;
            if b < 0x80 {
                return Ok(v);
            }
            shift += 7;
        }
        b = self.byte(record_at)?;
        if b > 0x0f {
            return Err(OefError::oef(format!(
                "the record at byte {} has a varint {} (at byte {})",
                record_at + self.base,
                if b & 0x80 != 0 { "longer than 5 bytes" } else { "that does not fit in 32 bits" },
                self.pos - 1 + self.base
            )));
        }
        Ok(v + ((b as u32) << 28))
    }
}

fn point_op(name: &str, xy: Vec<Json>) -> Json {
    Json::Obj(alloc::vec![(String::from("op"), Json::Str(String::from(name))), (String::from("xy"), Json::Arr(xy))])
}

fn bare_op(name: &str) -> Json {
    Json::Obj(alloc::vec![(String::from("op"), Json::Str(String::from(name)))])
}

/// Decode the §5.5 record stream in `bytes[start..end]` into ops. `threads`
/// are the document's thread ids (a font's colour layer ids) by index.
/// Strict: an `OefError` on an unknown tag, a point count of 0, a varint
/// longer than 5 bytes or over 32 bits, a thread index out of range, or a
/// record that runs past `end`. Byte positions in messages are indices into
/// `bytes`.
pub fn decode_packed_ops<S: AsRef<str>>(bytes: &[u8], threads: &[Option<S>], start: usize, end: usize) -> Result<Vec<Json>> {
    if !(start <= end && end <= bytes.len()) {
        return Err(OefError::oef(format!("bytes {} to {} are outside the {}-byte part", start, end, bytes.len())));
    }
    decode_records(bytes, threads, start, end, 0)
}

/// As `decode_packed_ops` over the whole of `program`, a slice that starts at
/// byte `base` of its part: positions in messages are indices into the part.
pub fn decode_packed_ops_at<S: AsRef<str>>(program: &[u8], threads: &[Option<S>], base: usize) -> Result<Vec<Json>> {
    decode_records(program, threads, 0, program.len(), base)
}

fn decode_records<S: AsRef<str>>(bytes: &[u8], threads: &[Option<S>], start: usize, end: usize, base: usize) -> Result<Vec<Json>> {
    let mut ops: Vec<Json> = Vec::new();
    let mut r = Records { bytes, pos: start, end, base };
    // Sums of 32-bit deltas, kept as JavaScript keeps them: in doubles.
    let mut x = 0.0f64;
    let mut y = 0.0f64;
    while r.pos < r.end {
        let record_at = r.pos;
        let tag = bytes[r.pos];
        r.pos += 1;
        match tag {
            tags::STITCH | tags::JUMP | tags::SEQUIN => {
                let n = r.varint(record_at)? as u64;
                if n == 0 {
                    return Err(OefError::oef(format!("the record at byte {} has 0 points; a point record needs at least 1", record_at + base)));
                }
                if n * 2 > (r.end - r.pos) as u64 {
                    return Err(r.truncated(record_at));
                }
                let mut xy: Vec<Json> = Vec::with_capacity(n as usize * 2);
                for _ in 0..n {
                    x += zigzag_decode(r.varint(record_at)?) as f64;
                    y += zigzag_decode(r.varint(record_at)?) as f64;
                    xy.push(Json::Num(x));
                    xy.push(Json::Num(y));
                }
                ops.push(point_op(
                    match tag {
                        tags::STITCH => "stitch",
                        tags::JUMP => "jump",
                        _ => "sequin",
                    },
                    xy,
                ));
            }
            tags::TRIM => ops.push(bare_op("trim")),
            tags::STOP => ops.push(bare_op("stop")),
            tags::COLOR => {
                let t = r.varint(record_at)? as usize;
                let id = match threads.get(t) {
                    Some(Some(id)) => id.as_ref(),
                    Some(None) => {
                        return Err(OefError::oef(format!("the color record at byte {} names thread {}, which has no id", record_at + base, t)));
                    }
                    None => {
                        return Err(OefError::oef(format!(
                            "the color record at byte {} names thread {}, but there {}",
                            record_at + base,
                            t,
                            if threads.len() == 1 { String::from("is 1 thread") } else { format!("are {} threads", threads.len()) }
                        )));
                    }
                };
                ops.push(Json::Obj(alloc::vec![
                    (String::from("op"), Json::Str(String::from("color"))),
                    (String::from("thread"), Json::Str(String::from(id))),
                ]));
            }
            _ => return Err(OefError::oef(format!("unknown record tag 0x{:02x} at byte {}", tag, record_at + base))),
        }
    }
    Ok(ops)
}

// ── Where programs live ──────────────────────────────────────────────

/// One step from a value to a member or an element of it.
#[derive(Clone, Copy)]
enum Step {
    Key(&'static str),
    Index(usize),
}

fn child_mut(value: &mut Json, step: Step) -> Option<&mut Json> {
    match step {
        Step::Key(key) => value.get_mut(key),
        Step::Index(i) => match value {
            Json::Arr(items) => items.get_mut(i),
            _ => None,
        },
    }
}

/// Every stitch program slot of the document, in document order, with the
/// way to it.
fn walk_programs<'a>(package_type: PackageType, document: &'a Json, found: &mut dyn FnMut(&'a Json, &str, &[Step])) {
    if !document.is_obj() {
        return;
    }
    let mut steps: Vec<Step> = Vec::new();
    match package_type {
        PackageType::Design => {
            if let Some(Json::Arr(objects)) = document.get("objects") {
                steps.push(Step::Key("objects"));
                walk_objects(objects, "/objects", &mut steps, found);
                steps.pop();
            }
            if let Some(stitches @ Json::Obj(_)) = document.get("stitches") {
                found(stitches, "/stitches", &[Step::Key("stitches")]);
            }
        }
        PackageType::Font => {
            if let Some(Json::Arr(glyphs)) = document.get("glyphs") {
                steps.push(Step::Key("glyphs"));
                for (g, glyph) in glyphs.iter().enumerate() {
                    if !glyph.is_obj() {
                        continue;
                    }
                    let base = format!("/glyphs/{}", g);
                    steps.push(Step::Index(g));
                    if let Some(Json::Arr(objects)) = glyph.get("objects") {
                        steps.push(Step::Key("objects"));
                        walk_objects(objects, &format!("{}/objects", base), &mut steps, found);
                        steps.pop();
                    }
                    if let Some(Json::Arr(sets)) = glyph.get("stitches") {
                        steps.push(Step::Key("stitches"));
                        for (k, set) in sets.iter().enumerate() {
                            if let Some(program @ Json::Obj(_)) = set.get("program") {
                                steps.push(Step::Index(k));
                                steps.push(Step::Key("program"));
                                found(program, &format!("{}/stitches/{}/program", base, k), steps.as_slice());
                                steps.pop();
                                steps.pop();
                            }
                        }
                        steps.pop();
                    }
                    steps.pop();
                }
                steps.pop();
            }
        }
    }
}

fn walk_objects<'a>(list: &'a [Json], base: &str, steps: &mut Vec<Step>, found: &mut dyn FnMut(&'a Json, &str, &[Step])) {
    for (i, object) in list.iter().enumerate() {
        if !object.is_obj() {
            continue;
        }
        steps.push(Step::Index(i));
        if let Some(stitches @ Json::Obj(_)) = object.get("stitches") {
            steps.push(Step::Key("stitches"));
            found(stitches, &format!("{}/{}/stitches", base, i), steps.as_slice());
            steps.pop();
        }
        if let Some(Json::Arr(children)) = object.get("children") {
            steps.push(Step::Key("children"));
            walk_objects(children, &format!("{}/{}/children", base, i), steps, found);
            steps.pop();
        }
        steps.pop();
    }
}

/// The document with each stitch program replaced as `visit` decides: it is
/// called with each program and its JSON Pointer in the document, and returns
/// a replacement or `None` to keep the program. The input is not changed, and
/// is returned as it is (borrowed) when nothing was replaced. Programs are
/// visited in document order wherever SPEC.md puts them: an object's
/// `stitches` (at any depth, through `children`), a design's `stitches`, a
/// glyph's objects, and the `program` of each of a glyph's stitch sets.
pub fn map_stitch_programs<'a>(
    package_type: PackageType,
    document: &'a Json,
    visit: &mut dyn FnMut(&Json, &str) -> Option<Json>,
) -> Cow<'a, Json> {
    let mut replacements: Vec<(Vec<Step>, Json)> = Vec::new();
    walk_programs(package_type, document, &mut |program, pointer, steps| {
        if let Some(replacement) = visit(program, pointer) {
            replacements.push((steps.to_vec(), replacement));
        }
    });
    if replacements.is_empty() {
        return Cow::Borrowed(document);
    }
    let mut out = document.clone();
    for (steps, replacement) in replacements {
        let mut slot = Some(&mut out);
        for step in steps {
            slot = slot.and_then(|value| child_mut(value, step));
        }
        if let Some(slot) = slot {
            *slot = replacement;
        }
    }
    Cow::Owned(out)
}

/// Call `visit` for each stitch program in the document (see `map_stitch_programs`).
pub fn for_each_stitch_program(package_type: PackageType, document: &Json, visit: &mut dyn FnMut(&Json, &str)) {
    walk_programs(package_type, document, &mut |program, pointer, _| visit(program, pointer));
}

/// A copy of `program` with member `from` replaced by `to: value`, in the
/// same position (a program that is not an object has no members: the copy is
/// `{ to: value }`).
///
/// As in the TypeScript, a program that already has a member `to` keeps one
/// member of that name: where it stands first, with whichever of the two
/// values was written last (its own, when it comes after `from`). And a
/// `from` the program does not have is not added when it names a member every
/// JavaScript object inherits (`from in program` is true of `toString`).
pub fn replace_program_member(program: &Json, from: &str, to: &str, value: Json) -> Json {
    let mut out: Vec<(String, Json)> = Vec::new();
    let mut found = OBJECT_PROTOTYPE_MEMBERS.contains(&from);
    let mut value = Some(value);
    for (key, member) in program.as_obj().unwrap_or(&[]) {
        if key == from {
            found = true;
            if let Some(value) = value.take() {
                set_member(&mut out, to, value);
            }
        } else {
            set_member(&mut out, key, member.clone());
        }
    }
    if !found {
        if let Some(value) = value.take() {
            set_member(&mut out, to, value);
        }
    }
    Json::Obj(out)
}

/// The members every JavaScript object inherits from `Object.prototype`.
pub(crate) const OBJECT_PROTOTYPE_MEMBERS: [&str; 12] = [
    "__proto__",
    "constructor",
    "hasOwnProperty",
    "isPrototypeOf",
    "propertyIsEnumerable",
    "toLocaleString",
    "toString",
    "valueOf",
    "__defineGetter__",
    "__defineSetter__",
    "__lookupGetter__",
    "__lookupSetter__",
];

/// A document's thread ids (a font's colour layer ids) by index; `None` where
/// a thread has no string id.
pub fn thread_ids(document: &Json) -> Vec<Option<String>> {
    match document.get("threads") {
        Some(Json::Arr(threads)) => threads.iter().map(|t| t.get("id").and_then(Json::as_str).map(String::from)).collect(),
        _ => Vec::new(),
    }
}

// ── Packing a document ───────────────────────────────────────────────

#[derive(Clone, Debug, Default)]
pub struct PackDocumentOptions {
    /// Path of the part the programs go in. Default `stitches.bin`.
    pub part: Option<String>,
    /// Pack only programs with at least this many points. Default 16.
    pub min_points: Option<f64>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct PackedDocument {
    /// The document with packed programs in place of their ops.
    pub document: Json,
    /// The part's bytes: every packed program, in document order.
    pub data: Vec<u8>,
    /// How many programs were packed.
    pub count: usize,
}

/// Where one packed program went.
#[derive(Clone, Debug, PartialEq)]
pub struct PackedProgram {
    /// JSON Pointer of the program in the document.
    pub pointer: String,
    pub offset: usize,
    pub length: usize,
}

fn count_points(ops: &[Json]) -> usize {
    let mut n = 0;
    for op in ops {
        if let (true, Some(Json::Arr(xy))) = (op.is_obj(), op.get("xy")) {
            n += xy.len() >> 1;
        }
    }
    n
}

/// The programs `pack_document` packs, in document order, and the part's
/// bytes: every program that can be packed and has at least `min_points`
/// points (SPEC.md §5.5).
pub fn pack_programs(package_type: PackageType, document: &Json, min_points: f64) -> (Vec<PackedProgram>, Vec<u8>) {
    let ids = thread_ids(document);
    let index = index_threads(&ids);
    let mut data: Vec<u8> = Vec::new();
    let mut packed: Vec<PackedProgram> = Vec::new();
    for_each_stitch_program(package_type, document, &mut |program, pointer| {
        let ops = match program.get("ops") {
            Some(Json::Arr(ops)) => ops,
            _ => return,
        };
        if !matches!(program.get("packed"), None | Some(Json::Null)) {
            return;
        }
        if (count_points(ops) as f64) < min_points {
            return;
        }
        let offset = data.len();
        if encode_into(&mut data, ops, &index).is_some() {
            return;
        }
        packed.push(PackedProgram { pointer: String::from(pointer), offset, length: data.len() - offset });
    });
    (packed, data)
}

/// The reference a packed program carries in place of its ops.
pub fn packed_ref(part: &str, offset: usize, length: usize) -> Json {
    Json::Obj(alloc::vec![
        (String::from("part"), Json::Str(String::from(part))),
        (String::from("offset"), Json::Num(offset as f64)),
        (String::from("length"), Json::Num(length as f64)),
    ])
}

/// Pack every program in the document that can be packed and has at least
/// `min_points` points (SPEC.md §5.5); the others stay inline. `None` when no
/// program was packed. The input is not changed; the output is a function of
/// the input alone.
pub fn pack_document(package_type: PackageType, document: &Json, options: &PackDocumentOptions) -> Option<PackedDocument> {
    let part = options.part.as_deref().unwrap_or(PACKED_STITCHES_PATH);
    let min_points = options.min_points.unwrap_or(DEFAULT_PACK_MIN_POINTS);
    let (packed, data) = pack_programs(package_type, document, min_points);
    if packed.is_empty() {
        return None;
    }
    let count = packed.len();
    // The programs come back in the order they were visited.
    let mut next = packed.into_iter().peekable();
    let document = map_stitch_programs(package_type, document, &mut |program, pointer| {
        if next.peek().map(|p| p.pointer.as_str()) != Some(pointer) {
            return None;
        }
        let p = next.next()?;
        Some(replace_program_member(program, "ops", "packed", packed_ref(part, p.offset, p.length)))
    })
    .into_owned();
    Some(PackedDocument { document, data, count })
}
