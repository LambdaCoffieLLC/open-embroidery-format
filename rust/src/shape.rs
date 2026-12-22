// SPDX-License-Identifier: Apache-2.0
//! `shape.ts`: the shape a reader relies on (SPEC.md §4, §5, §8, §9, §12).
//!
//! OEF files come from untrusted sources. A package reader checks, after
//! expanding packed programs, that every member a reader computes with has
//! the type the specification gives it, and refuses the package with an
//! `OefError` naming the member (a JSON Pointer) when one does not: a reader
//! then never meets a `null` glyph, a stitch program without `ops`, or a
//! `unitsPerMm` of 0 that turns every stitch into NaN.
//!
//! This is not validation (`validate` checks every rule and reports issues);
//! it is the minimum below which a file cannot be read at all. Optional
//! members that are `null` count as absent. Unknown members, object types and
//! ops pass: readers ignore them (SPEC.md §10.1).

use alloc::format;
use alloc::string::String;
use alloc::vec::Vec;

use crate::errors::{OefError, Result};
use crate::json::{number_to_string, stringify, Json};
use crate::packed::PackageType;

fn is_finite_number(v: Option<&Json>) -> bool {
    matches!(v, Some(Json::Num(n)) if n.is_finite())
}

fn is_positive(v: Option<&Json>) -> bool {
    matches!(v, Some(Json::Num(n)) if n.is_finite() && *n > 0.0)
}

/// How a value is shown in a message: `missing` for an absent one, a number
/// as JavaScript prints it (`NaN`, `Infinity`), anything else as JSON.
fn show(v: Option<&Json>) -> String {
    match v {
        None => String::from("missing"),
        Some(Json::Num(n)) => number_to_string(*n),
        Some(v) => stringify(v),
    }
}

/// An optional member: `None` when it is absent or `null`.
fn present<'a>(o: &'a Json, key: &str) -> Option<&'a Json> {
    match o.get(key) {
        None | Some(Json::Null) => None,
        v => v,
    }
}

/// Why `value` is not a stitch program a reader can sew (SPEC.md §5), or
/// `None` when it is one: an object with `ops`, an array of op objects, each
/// with a string `op`; `stitch`, `jump` and `sequin` with an `xy` of an even
/// number (at least two) of finite numbers; `color` with a string `thread`.
/// A program still `packed` (not expanded by the package reader) passes when
/// its reference is an object. Ops this version does not define pass whatever
/// their members (readers ignore them, SPEC.md §5.1). `value` is `None` for a
/// missing member (JavaScript's `undefined`).
pub fn stitch_program_problem(value: Option<&Json>) -> Option<String> {
    let program = match value {
        Some(program @ Json::Obj(_)) => program,
        _ => return Some(format!("a stitch program must be an object, not {}", show(value))),
    };
    let ops = match present(program, "ops") {
        None => {
            if matches!(program.get("packed"), Some(Json::Obj(_))) {
                return None;
            }
            return Some(String::from("a stitch program needs \"ops\" (an array of operations)"));
        }
        Some(Json::Arr(ops)) => ops,
        other => return Some(format!("\"ops\" must be an array of operations, not {}", show(other))),
    };
    for (i, op) in ops.iter().enumerate() {
        if !op.is_obj() {
            return Some(format!("ops/{} must be an operation object, not {}", i, show(Some(op))));
        }
        let name = match op.get("op") {
            Some(Json::Str(name)) => name.as_str(),
            _ => return Some(format!("ops/{} needs a string \"op\"", i)),
        };
        if matches!(name, "stitch" | "jump" | "sequin") {
            let xy = match op.get("xy") {
                Some(Json::Arr(xy)) if xy.len() >= 2 && xy.len() % 2 == 0 => xy,
                _ => return Some(format!("ops/{} ({}) needs \"xy\", an even number (at least two) of coordinates", i, name)),
            };
            for (k, v) in xy.iter().enumerate() {
                if !is_finite_number(Some(v)) {
                    return Some(format!("ops/{}/xy/{} must be a number, not {}", i, k, show(Some(v))));
                }
            }
        } else if name == "color" && !matches!(op.get("thread"), Some(Json::Str(_))) {
            return Some(format!("ops/{} (color) needs a string \"thread\"", i));
        }
    }
    None
}

struct Shape<'a> {
    place: &'a str,
}

impl Shape<'_> {
    fn fail(&self, pointer: &str, message: &str) -> OefError {
        OefError::oef(format!("{}#{}: {}", self.place, pointer, message))
    }

    fn positive(&self, o: &Json, key: &str, pointer: &str, why: &str) -> Result<()> {
        if !is_positive(o.get(key)) {
            return Err(self.fail(&format!("{}/{}", pointer, key), &format!("must be a positive number{}, not {}", why, show(o.get(key)))));
        }
        Ok(())
    }

    /// An optional member: absent or null, or a finite number (at least 0 when `non_negative`).
    fn optional_number(&self, o: &Json, key: &str, pointer: &str, non_negative: bool) -> Result<()> {
        let v = match present(o, key) {
            None => return Ok(()),
            Some(v) => v,
        };
        let ok = match v {
            Json::Num(n) => n.is_finite() && !(non_negative && *n < 0.0),
            _ => false,
        };
        if !ok {
            return Err(self.fail(
                &format!("{}/{}", pointer, key),
                &format!("must be a number{}, not {}", if non_negative { " of 0 or more" } else { "" }, show(Some(v))),
            ));
        }
        Ok(())
    }

    /// An optional member: absent or null, or an object. Returns it.
    fn optional_object<'j>(&self, o: &'j Json, key: &str, pointer: &str) -> Result<Option<&'j Json>> {
        match present(o, key) {
            None => Ok(None),
            Some(v @ Json::Obj(_)) => Ok(Some(v)),
            Some(v) => Err(self.fail(&format!("{}/{}", pointer, key), &format!("must be an object, not {}", show(Some(v))))),
        }
    }

    /// An optional member: absent or null, or an array. Returns it.
    fn optional_array<'j>(&self, o: &'j Json, key: &str, pointer: &str) -> Result<Option<&'j [Json]>> {
        match present(o, key) {
            None => Ok(None),
            Some(Json::Arr(items)) => Ok(Some(items)),
            Some(v) => Err(self.fail(&format!("{}/{}", pointer, key), &format!("must be an array, not {}", show(Some(v))))),
        }
    }

    /// Each element of a list must be an object.
    fn objects(&self, list: &[Json], pointer: &str, what: &str) -> Result<()> {
        for (i, item) in list.iter().enumerate() {
            if !item.is_obj() {
                return Err(self.fail(&format!("{}/{}", pointer, i), &format!("must be {} object, not {}", what, show(Some(item)))));
            }
        }
        Ok(())
    }

    fn program(&self, value: Option<&Json>, pointer: &str) -> Result<()> {
        match stitch_program_problem(value) {
            Some(problem) => Err(self.fail(pointer, &problem)),
            None => Ok(()),
        }
    }

    /// An optional program member: absent or null, or a program.
    fn optional_program(&self, o: &Json, key: &str, pointer: &str) -> Result<()> {
        match present(o, key) {
            None => Ok(()),
            v => self.program(v, &format!("{}/{}", pointer, key)),
        }
    }

    fn threads(&self, doc: &Json, word: &str) -> Result<()> {
        let threads = doc.get("threads").and_then(Json::as_arr).unwrap_or(&[]);
        self.objects(threads, "/threads", &format!("a {}", word))?;
        for (i, t) in threads.iter().enumerate() {
            if !matches!(t.get("id"), Some(Json::Str(_))) {
                return Err(self.fail(&format!("/threads/{}/id", i), &format!("a {} needs a string \"id\", not {}", word, show(t.get("id")))));
            }
            if !matches!(t.get("color"), Some(Json::Str(_))) {
                return Err(self.fail(&format!("/threads/{}/color", i), &format!("a {} needs a string \"color\", not {}", word, show(t.get("color")))));
            }
        }
        Ok(())
    }

    /// Objects (SPEC.md §6), and the children of groups, at any depth.
    fn object_list(&self, list: &[Json], pointer: &str) -> Result<()> {
        let mut stack: Vec<(&[Json], String)> = alloc::vec![(list, String::from(pointer))];
        while let Some((items, base)) = stack.pop() {
            self.objects(items, &base, "an")?;
            for (i, obj) in items.iter().enumerate() {
                self.optional_program(obj, "stitches", &format!("{}/{}", base, i))?;
                if let Some(Json::Arr(children)) = obj.get("children") {
                    stack.push((children, format!("{}/{}/children", base, i)));
                }
            }
        }
        Ok(())
    }
}

/// Refuse, with an `OefError` naming the member, a document whose shape a
/// reader cannot work with (see the module comment). `place` names the part
/// (`None`: `font.json` or `design.json`, by the type). Packed programs may be
/// expanded or not. `document` is `None` for JavaScript's `undefined`.
pub fn assert_document_shape(package_type: PackageType, document: Option<&Json>, place: Option<&str>) -> Result<()> {
    let place = place.unwrap_or(package_type.document_path());
    let c = Shape { place };
    let doc = match document {
        Some(doc @ Json::Obj(_)) => doc,
        _ => return Err(OefError::oef(format!("{}: the document must be a JSON object, not {}", place, show(document)))),
    };
    let required: &[(&str, &str)] = match package_type {
        PackageType::Design => &[("unitsPerMm", "number"), ("threads", "array"), ("objects", "array")],
        PackageType::Font => &[("unitsPerMm", "number"), ("family", "string"), ("kind", "string"), ("metrics", "object"), ("threads", "array"), ("glyphs", "array")],
    };
    for (key, kind) in required {
        let v = doc.get(key);
        let ok = match *kind {
            "array" => matches!(v, Some(Json::Arr(_))),
            "object" => matches!(v, Some(Json::Obj(_))),
            "number" => matches!(v, Some(Json::Num(_))),
            _ => matches!(v, Some(Json::Str(_))),
        };
        if !ok {
            let message = match v {
                None => String::from("is required"),
                Some(_) => format!("must be {} {}, not {}", if matches!(*kind, "array" | "object") { "an" } else { "a" }, kind, show(v)),
            };
            return Err(c.fail(&format!("/{}", key), &message));
        }
    }
    // §4.1: every length is value / unitsPerMm.
    c.positive(doc, "unitsPerMm", "", " (SPEC.md §4.1)")?;
    match package_type {
        PackageType::Design => design_shape(&c, doc),
        PackageType::Font => font_shape(&c, doc),
    }
}

fn design_shape(c: &Shape<'_>, doc: &Json) -> Result<()> {
    c.threads(doc, "thread")?;
    c.object_list(doc.get("objects").and_then(Json::as_arr).unwrap_or(&[]), "/objects")?;
    c.optional_program(doc, "stitches", "")?;
    if let Some(hoop) = c.optional_object(doc, "hoop", "")? {
        c.positive(hoop, "width", "/hoop", "")?;
        c.positive(hoop, "height", "/hoop", "")?;
    }
    if let Some(machine) = c.optional_object(doc, "machine", "")? {
        for key in ["maxStitchLength", "minStitchLength", "trimJumpLength"] {
            c.optional_number(machine, key, "/machine", true)?;
        }
    }
    c.optional_object(doc, "defaults", "")?;
    Ok(())
}

fn font_shape(c: &Shape<'_>, doc: &Json) -> Result<()> {
    // §9.2: text is set at k = S / referenceHeight.
    if let Some(metrics) = doc.get("metrics") {
        c.positive(metrics, "referenceHeight", "/metrics", " (SPEC.md §9.2)")?;
    }
    c.threads(doc, "colour layer")?;

    if let Some(sizes) = c.optional_array(doc, "stitchSizes", "")? {
        c.objects(sizes, "/stitchSizes", "a stitch size")?;
        for (i, s) in sizes.iter().enumerate() {
            if !matches!(s.get("id"), Some(Json::Str(_))) {
                return Err(c.fail(&format!("/stitchSizes/{}/id", i), &format!("a stitch size needs a string \"id\", not {}", show(s.get("id")))));
            }
            c.positive(s, "height", &format!("/stitchSizes/{}", i), "")?;
            if let Some(range) = present(s, "scaleRange") {
                let ok = match range {
                    Json::Arr(r) if r.len() == 2 && is_positive(r.first()) && is_positive(r.get(1)) => {
                        r[0].as_f64().unwrap_or(0.0) <= r[1].as_f64().unwrap_or(0.0)
                    }
                    _ => false,
                };
                if !ok {
                    return Err(c.fail(&format!("/stitchSizes/{}/scaleRange", i), &format!("must be [min, max], two positive numbers, not {}", show(Some(range)))));
                }
            }
        }
    }
    if let Some(spacing) = c.optional_object(doc, "spacing", "")? {
        for key in ["letter", "word", "line"] {
            c.optional_number(spacing, key, "/spacing", false)?;
        }
    }
    if let Some(kerning) = c.optional_object(doc, "kerning", "")? {
        let pairs = c.optional_array(kerning, "pairs", "/kerning")?.unwrap_or(&[]);
        for (i, p) in pairs.iter().enumerate() {
            let ok = match p {
                Json::Arr(p) => p.len() == 3 && matches!(p[0], Json::Str(_)) && matches!(p[1], Json::Str(_)) && is_finite_number(p.get(2)),
                _ => false,
            };
            if !ok {
                return Err(c.fail(&format!("/kerning/pairs/{}", i), &format!("a kerning pair is [leftGlyphId, rightGlyphId, value], not {}", show(Some(p)))));
            }
        }
    }
    c.optional_object(doc, "defaults", "")?;
    if let Some(overrides) = c.optional_array(doc, "sizeOverrides", "")? {
        c.objects(overrides, "/sizeOverrides", "a size override")?;
        for (i, o) in overrides.iter().enumerate() {
            if !is_finite_number(o.get("maxSize")) {
                return Err(c.fail(&format!("/sizeOverrides/{}/maxSize", i), &format!("must be a number, not {}", show(o.get("maxSize")))));
            }
            if !matches!(o.get("defaults"), Some(Json::Obj(_))) {
                return Err(c.fail(&format!("/sizeOverrides/{}/defaults", i), &format!("must be an object, not {}", show(o.get("defaults")))));
            }
        }
    }

    let glyphs = doc.get("glyphs").and_then(Json::as_arr).unwrap_or(&[]);
    c.objects(glyphs, "/glyphs", "a glyph")?;
    for (g, glyph) in glyphs.iter().enumerate() {
        let base = format!("/glyphs/{}", g);
        c.optional_number(glyph, "advance", &base, false)?;
        if let Some(objects) = c.optional_array(glyph, "objects", &base)? {
            c.object_list(objects, &format!("{}/objects", base))?;
        }
        let sets = match c.optional_array(glyph, "stitches", &base)? {
            Some(sets) => sets,
            None => continue,
        };
        c.objects(sets, &format!("{}/stitches", base), "a stitch set")?;
        for (k, set) in sets.iter().enumerate() {
            // §9.5: size, advance and program are required.
            if !matches!(set.get("size"), Some(Json::Str(_))) {
                return Err(c.fail(&format!("{}/stitches/{}/size", base, k), &format!("a stitch set needs a string \"size\", not {}", show(set.get("size")))));
            }
            if !is_finite_number(set.get("advance")) {
                return Err(c.fail(&format!("{}/stitches/{}/advance", base, k), &format!("a stitch set needs a number \"advance\", not {}", show(set.get("advance")))));
            }
            c.program(set.get("program"), &format!("{}/stitches/{}/program", base, k))?;
        }
    }
    Ok(())
}
