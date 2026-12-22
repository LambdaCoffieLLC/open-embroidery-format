// SPDX-License-Identifier: Apache-2.0
//! `path-data.ts`: path data (SPEC.md §4.4), the strict subset OEF files
//! carry, and a converter from any SVG path data into it.
//!
//! The subset is absolute `M`, `L`, `C`, `Q` and `Z`, every segment with its
//! own command letter, tokens separated by spaces or commas, numbers in JSON
//! syntax, and every subpath starting with `M` (so `Z` is followed by `M` or
//! the end of the path).

use alloc::format;
use alloc::string::String;
use alloc::vec::Vec;

use crate::json::number_to_string;

pub mod math;
pub mod number;

/// One command of the strict subset (`OefPathCommand`).
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum PathCommand {
    M { x: f64, y: f64 },
    L { x: f64, y: f64 },
    C { x1: f64, y1: f64, x2: f64, y2: f64, x: f64, y: f64 },
    Q { x1: f64, y1: f64, x: f64, y: f64 },
    Z,
}

impl PathCommand {
    /// The command letter (`type`).
    pub fn letter(&self) -> char {
        match self {
            PathCommand::M { .. } => 'M',
            PathCommand::L { .. } => 'L',
            PathCommand::C { .. } => 'C',
            PathCommand::Q { .. } => 'Q',
            PathCommand::Z => 'Z',
        }
    }
}

/// Raised for path data that cannot be parsed (`OefPathError`). `position` is
/// a token index (strict) or an offset in UTF-16 code units (SVG).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct OefPathError {
    pub message: String,
    pub position: usize,
    /// The message quotes eight UTF-16 code units of the input, and they end
    /// in the middle of a surrogate pair: JavaScript's message holds the lone
    /// half, which a Rust string cannot. It is U+FFFD here.
    pub lossy: bool,
}

impl OefPathError {
    fn new(message: String, position: usize) -> Self {
        OefPathError { message, position, lossy: false }
    }
}

impl core::fmt::Display for OefPathError {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.write_str(&self.message)
    }
}

// core::error::Error (Rust 1.81), so `?` into `Box<dyn Error>` works without std.
impl core::error::Error for OefPathError {}

pub type PathResult<T> = core::result::Result<T, OefPathError>;

// ── Strict subset ────────────────────────────────────────────────────

/// `/^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?$/`
fn is_json_number(token: &str) -> bool {
    let b = token.as_bytes();
    let mut i = 0;
    if b.get(i) == Some(&b'-') {
        i += 1;
    }
    match b.get(i) {
        Some(b'0') => i += 1,
        Some(b'1'..=b'9') => {
            while b.get(i).is_some_and(u8::is_ascii_digit) {
                i += 1;
            }
        }
        _ => return false,
    }
    if b.get(i) == Some(&b'.') {
        i += 1;
        let from = i;
        while b.get(i).is_some_and(u8::is_ascii_digit) {
            i += 1;
        }
        if i == from {
            return false;
        }
    }
    if matches!(b.get(i), Some(b'e' | b'E')) {
        i += 1;
        if matches!(b.get(i), Some(b'+' | b'-')) {
            i += 1;
        }
        let from = i;
        while b.get(i).is_some_and(u8::is_ascii_digit) {
            i += 1;
        }
        if i == from {
            return false;
        }
    }
    i == b.len()
}

struct StrictTokens<'a> {
    tokens: Vec<&'a str>,
    i: usize,
    last_command: usize,
}

impl StrictTokens<'_> {
    fn num(&mut self) -> PathResult<f64> {
        let i = self.i;
        let token = match self.tokens.get(i) {
            Some(token) => *token,
            None => {
                return Err(OefPathError::new(format!("path data ends in the middle of a \"{}\" segment", self.tokens[self.last_command]), i));
            }
        };
        if !is_json_number(token) {
            return Err(OefPathError::new(format!("token {} (\"{}\") is not a number in JSON syntax", i, token), i));
        }
        // A JSON number is a Rust float literal too; both round to the nearest double.
        let value = token.parse::<f64>().unwrap_or(f64::NAN);
        if !value.is_finite() {
            return Err(OefPathError::new(format!("token {} (\"{}\") is not a finite number", i, token), i));
        }
        self.i += 1;
        Ok(value)
    }
}

/// Parse path data in the strict OEF subset. An `OefPathError` on anything
/// outside it, naming the offending token.
pub fn parse_path_data(d: &str) -> PathResult<Vec<PathCommand>> {
    let trimmed = d.trim_matches(' ');
    if trimmed.is_empty() {
        return Err(OefPathError::new(String::from("path data is empty; a path needs at least one subpath"), 0));
    }
    // `split(/[ ,]+/)`: a run of separators at either end leaves an empty token there.
    let mut tokens: Vec<&str> = Vec::new();
    let bytes = trimmed.as_bytes();
    let is_separator = |b: u8| b == b' ' || b == b',';
    let mut from = 0;
    let mut at = 0;
    while at < bytes.len() {
        if is_separator(bytes[at]) {
            tokens.push(&trimmed[from..at]);
            while at < bytes.len() && is_separator(bytes[at]) {
                at += 1;
            }
            from = at;
        } else {
            at += 1;
        }
    }
    tokens.push(&trimmed[from..]);

    let mut out: Vec<PathCommand> = Vec::new();
    let mut t = StrictTokens { tokens, i: 0, last_command: 0 };
    let mut after_close = false;
    while t.i < t.tokens.len() {
        let i = t.i;
        let token = t.tokens[i];
        if token.is_empty() {
            return Err(OefPathError::new(String::from("path data has a leading or trailing comma"), i));
        }
        if !matches!(token, "M" | "L" | "C" | "Q" | "Z") {
            if token.len() == 1 && b"mlcqzhvsta".contains(&token.as_bytes()[0].to_ascii_lowercase()) {
                return Err(OefPathError::new(
                    format!("command \"{}\" (token {}) is not in the OEF subset (absolute M, L, C, Q, Z); convert with normalizeSvgPathData", token, i),
                    i,
                ));
            }
            if is_json_number(token) && !out.is_empty() {
                return Err(OefPathError::new(format!("token {} (\"{}\") repeats the previous command implicitly; write its letter again", i, token), i));
            }
            return Err(OefPathError::new(format!("token {} (\"{}\") is not a command letter", i, token), i));
        }
        if out.is_empty() && token != "M" {
            return Err(OefPathError::new(format!("path data must start with \"M\", not \"{}\"", token), i));
        }
        if after_close && token != "M" {
            return Err(OefPathError::new(format!("\"{}\" (token {}) follows \"Z\"; a new subpath must start with \"M\"", token, i), i));
        }
        t.last_command = i;
        t.i += 1;
        out.push(match token {
            "M" => {
                let x = t.num()?;
                PathCommand::M { x, y: t.num()? }
            }
            "L" => {
                let x = t.num()?;
                PathCommand::L { x, y: t.num()? }
            }
            "C" => {
                let x1 = t.num()?;
                let y1 = t.num()?;
                let x2 = t.num()?;
                let y2 = t.num()?;
                let x = t.num()?;
                PathCommand::C { x1, y1, x2, y2, x, y: t.num()? }
            }
            "Q" => {
                let x1 = t.num()?;
                let y1 = t.num()?;
                let x = t.num()?;
                PathCommand::Q { x1, y1, x, y: t.num()? }
            }
            _ => PathCommand::Z,
        });
        after_close = token == "Z";
    }
    Ok(out)
}

/// Whether `d` is path data in the strict OEF subset.
pub fn is_strict_path_data(d: &str) -> bool {
    parse_path_data(d).is_ok()
}

/// Write commands as strict path data, numbers in their shortest round-trip
/// form (`-0` becomes `0`), each rounded to `precision` decimal places first
/// when one is given (0 to 100, as `toFixed` takes). An `OefPathError` on a
/// non-finite number.
pub fn format_path_data(commands: &[PathCommand], precision: Option<u32>) -> PathResult<String> {
    let mut out = String::new();
    let n = |out: &mut String, v: f64| -> PathResult<()> {
        out.push(' ');
        format_number(out, v, precision)
    };
    for (i, c) in commands.iter().enumerate() {
        if i > 0 {
            out.push(' ');
        }
        out.push(c.letter());
        match *c {
            PathCommand::M { x, y } | PathCommand::L { x, y } => {
                n(&mut out, x)?;
                n(&mut out, y)?;
            }
            PathCommand::C { x1, y1, x2, y2, x, y } => {
                for v in [x1, y1, x2, y2, x, y] {
                    n(&mut out, v)?;
                }
            }
            PathCommand::Q { x1, y1, x, y } => {
                for v in [x1, y1, x, y] {
                    n(&mut out, v)?;
                }
            }
            PathCommand::Z => {}
        }
    }
    Ok(out)
}

fn format_number(out: &mut String, v: f64, precision: Option<u32>) -> PathResult<()> {
    if !v.is_finite() {
        return Err(OefPathError::new(format!("path coordinate {} is not a finite number", number_to_string(v)), 0));
    }
    let mut x = v;
    if let Some(digits) = precision {
        if math::abs(x) < 1e21 {
            x = number::round_to_decimals(x, digits);
        }
    }
    // `-0` is written `0`, which `number_to_string` does too.
    out.push_str(&number_to_string(x));
    Ok(())
}

// ── Any SVG path data ────────────────────────────────────────────────

/// Convert any SVG path data (SVG 1.1 / SVG 2 grammar) into the strict OEF
/// subset: relative commands become absolute, `H`/`V` become `L`, `S`/`T`
/// become `C`/`Q` with their reflected control points, implicit repeats get
/// their own letters, arcs become cubic Béziers (at most 90° each), and a
/// subpath that continues after `Z` gets an explicit `M`.
pub fn normalize_svg_path_data(d: &str, precision: Option<u32>) -> PathResult<String> {
    format_path_data(&parse_svg_path_data(d)?, precision)
}

/// Parse any SVG path data into strict-subset commands (see `normalize_svg_path_data`).
pub fn parse_svg_path_data(d: &str) -> PathResult<Vec<PathCommand>> {
    // Positions are JavaScript string offsets: UTF-16 code units.
    let units: Vec<u16> = d.encode_utf16().collect();
    let mut s = SvgScanner { d: &units, pos: 0 };
    let mut out: Vec<PathCommand> = Vec::new();
    let (mut cx, mut cy, mut sx, mut sy) = (0.0f64, 0.0f64, 0.0f64, 0.0f64);
    let mut cubic_ctrl: Option<(f64, f64)> = None;
    let mut quad_ctrl: Option<(f64, f64)> = None;
    let mut command: u8 = 0;
    // The current subpath has been closed and nothing drawn since.
    let mut closed = false;

    s.skip_space();
    if s.done() {
        return Err(OefPathError::new(String::from("path data is empty"), 0));
    }

    loop {
        s.skip_space();
        if s.done() {
            break;
        }
        if let Some(letter) = s.peek_command() {
            s.pos += 1;
            command = letter;
        } else {
            if command == 0 {
                return Err(OefPathError::new(format!("path data must start with a command, at {}", s.pos), s.pos));
            }
            if command == b'Z' || command == b'z' {
                return Err(OefPathError::new(format!("unexpected number after \"{}\" at {}", command as char, s.pos), s.pos));
            }
            // Implicit repetition: after a moveto, extra pairs are linetos.
            if command == b'M' {
                command = b'L';
            } else if command == b'm' {
                command = b'l';
            }
        }
        if out.is_empty() && command != b'M' && command != b'm' {
            // `s.pos - 1`: the position is at least 1 here, a letter having been read.
            return Err(OefPathError::new(format!("path data must start with a moveto, not \"{}\"", command as char), s.pos.wrapping_sub(1)));
        }
        let rel = command.is_ascii_lowercase();
        let ox = if rel { cx } else { 0.0 };
        let oy = if rel { cy } else { 0.0 };
        let mut next_cubic: Option<(f64, f64)> = None;
        let mut next_quad: Option<(f64, f64)> = None;
        // After Z a drawing command starts a new subpath at the old start point.
        let ensure_start = move |out: &mut Vec<PathCommand>, closed: &mut bool| {
            if *closed {
                out.push(PathCommand::M { x: sx, y: sy });
                *closed = false;
            }
        };

        match command.to_ascii_uppercase() {
            b'M' => {
                let x = s.number()? + ox;
                let y = s.number()? + oy;
                out.push(PathCommand::M { x, y });
                cx = x;
                sx = x;
                cy = y;
                sy = y;
                closed = false;
                // The next pairs (implicit) are linetos.
                command = if rel { b'l' } else { b'L' };
            }
            b'L' => {
                let x = s.number()? + ox;
                let y = s.number()? + oy;
                ensure_start(&mut out, &mut closed);
                out.push(PathCommand::L { x, y });
                cx = x;
                cy = y;
            }
            b'H' => {
                let x = s.number()? + ox;
                ensure_start(&mut out, &mut closed);
                out.push(PathCommand::L { x, y: cy });
                cx = x;
            }
            b'V' => {
                let y = s.number()? + oy;
                ensure_start(&mut out, &mut closed);
                out.push(PathCommand::L { x: cx, y });
                cy = y;
            }
            b'C' => {
                let x1 = s.number()? + ox;
                let y1 = s.number()? + oy;
                let x2 = s.number()? + ox;
                let y2 = s.number()? + oy;
                let x = s.number()? + ox;
                let y = s.number()? + oy;
                ensure_start(&mut out, &mut closed);
                out.push(PathCommand::C { x1, y1, x2, y2, x, y });
                next_cubic = Some((x2, y2));
                cx = x;
                cy = y;
            }
            b'S' => {
                let x2 = s.number()? + ox;
                let y2 = s.number()? + oy;
                let x = s.number()? + ox;
                let y = s.number()? + oy;
                let (x1, y1) = match cubic_ctrl {
                    Some((px, py)) => (2.0 * cx - px, 2.0 * cy - py),
                    None => (cx, cy),
                };
                ensure_start(&mut out, &mut closed);
                out.push(PathCommand::C { x1, y1, x2, y2, x, y });
                next_cubic = Some((x2, y2));
                cx = x;
                cy = y;
            }
            b'Q' => {
                let x1 = s.number()? + ox;
                let y1 = s.number()? + oy;
                let x = s.number()? + ox;
                let y = s.number()? + oy;
                ensure_start(&mut out, &mut closed);
                out.push(PathCommand::Q { x1, y1, x, y });
                next_quad = Some((x1, y1));
                cx = x;
                cy = y;
            }
            b'T' => {
                let x = s.number()? + ox;
                let y = s.number()? + oy;
                let (x1, y1) = match quad_ctrl {
                    Some((px, py)) => (2.0 * cx - px, 2.0 * cy - py),
                    None => (cx, cy),
                };
                ensure_start(&mut out, &mut closed);
                out.push(PathCommand::Q { x1, y1, x, y });
                next_quad = Some((x1, y1));
                cx = x;
                cy = y;
            }
            b'A' => {
                let rx = s.number()?;
                let ry = s.number()?;
                let rotation = s.number()?;
                let large = s.flag()?;
                let sweep = s.flag()?;
                let x = s.number()? + ox;
                let y = s.number()? + oy;
                ensure_start(&mut out, &mut closed);
                arc_to_cubics(&mut out, cx, cy, rx, ry, rotation, large, sweep, x, y);
                cx = x;
                cy = y;
            }
            _ => {
                // Z. A repeated Z closes nothing new.
                if !closed {
                    out.push(PathCommand::Z);
                }
                cx = sx;
                cy = sy;
                closed = true;
            }
        }
        cubic_ctrl = next_cubic;
        quad_ctrl = next_quad;
    }
    Ok(out)
}

struct SvgScanner<'a> {
    d: &'a [u16],
    pos: usize,
}

fn is_space(c: u16) -> bool {
    c == 0x20 || c == 0x09 || c == 0x0a || c == 0x0d || c == 0x0c
}

fn is_digit(c: u16) -> bool {
    (0x30..=0x39).contains(&c)
}

impl SvgScanner<'_> {
    fn done(&self) -> bool {
        self.pos >= self.d.len()
    }

    fn at(&self, p: usize) -> Option<u16> {
        self.d.get(p).copied()
    }

    fn skip_space(&mut self) {
        while self.at(self.pos).is_some_and(is_space) {
            self.pos += 1;
        }
    }

    /// Skip whitespace and at most one comma.
    fn skip_comma_space(&mut self) {
        self.skip_space();
        if self.at(self.pos) == Some(0x2c) {
            self.pos += 1;
            self.skip_space();
        }
    }

    fn peek_command(&self) -> Option<u8> {
        match self.at(self.pos) {
            Some(ch) if ch < 0x80 && b"MmLlHhVvCcSsQqTtAaZz".contains(&(ch as u8)) => Some(ch as u8),
            _ => None,
        }
    }

    fn digits(&self, from: usize) -> usize {
        let mut p = from;
        while self.at(p).is_some_and(is_digit) {
            p += 1;
        }
        p
    }

    fn ascii(&self, from: usize, to: usize) -> String {
        self.d[from..to].iter().map(|u| *u as u8 as char).collect()
    }

    fn number(&mut self) -> PathResult<f64> {
        self.skip_comma_space();
        let start = self.pos;
        let mut p = start;
        let mut negative = false;
        if matches!(self.at(p), Some(0x2b | 0x2d)) {
            negative = self.at(p) == Some(0x2d);
            p += 1;
        }
        let int_from = p;
        p = self.digits(p);
        let int_to = p;
        let (mut frac_from, mut frac_to) = (p, p);
        if self.at(p) == Some(0x2e) {
            frac_from = p + 1;
            p = self.digits(frac_from);
            frac_to = p;
        }
        if int_to == int_from && frac_to == frac_from {
            let quoted = if start < self.d.len() {
                let window = &self.d[start..(start + 8).min(self.d.len())];
                match String::from_utf16(window) {
                    Ok(text) => (format!(" (\"{}\")", text), false),
                    Err(_) => (format!(" (\"{}\")", String::from_utf16_lossy(window)), true),
                }
            } else {
                (String::from(" (end of path data)"), false)
            };
            return Err(OefPathError { message: format!("expected a number at {}{}", start, quoted.0), position: start, lossy: quoted.1 });
        }
        let mut exponent: Option<(bool, String)> = None;
        if matches!(self.at(p), Some(0x65 | 0x45)) {
            let mut q = p + 1;
            let mut exp_negative = false;
            if matches!(self.at(q), Some(0x2b | 0x2d)) {
                exp_negative = self.at(q) == Some(0x2d);
                q += 1;
            }
            let exp_to = self.digits(q);
            if exp_to > q {
                exponent = Some((exp_negative, self.ascii(q, exp_to)));
                p = exp_to;
            }
        }
        let int_digits = self.ascii(int_from, int_to);
        let frac_digits = self.ascii(frac_from, frac_to);
        let value = number::decimal_to_number(negative, &int_digits, &frac_digits, exponent.as_ref().map(|(neg, digits)| (*neg, digits.as_str())));
        if !value.is_finite() {
            return Err(OefPathError::new(format!("number at {} is not finite", start), start));
        }
        self.pos = p;
        Ok(value)
    }

    fn flag(&mut self) -> PathResult<bool> {
        self.skip_comma_space();
        match self.at(self.pos) {
            Some(ch @ (0x30 | 0x31)) => {
                self.pos += 1;
                Ok(ch == 0x31)
            }
            _ => Err(OefPathError::new(format!("expected an arc flag (0 or 1) at {}", self.pos), self.pos)),
        }
    }
}

/// `Math.max(a, b)` for `a` that is not NaN.
fn max(a: f64, b: f64) -> f64 {
    if b.is_nan() || b > a || (a == 0.0 && b == 0.0 && a.is_sign_negative()) {
        b
    } else {
        a
    }
}

/// Append an SVG elliptical arc from (x1, y1) to (x2, y2) as cubic Béziers,
/// following the SVG implementation notes (endpoint to centre
/// parameterisation, out-of-range radii scaled up).
///
/// The trigonometry is `math`'s, V8's algorithms evaluated as written. A
/// JavaScript engine may compute the last bit of a sine differently (V8
/// itself does where its compiler fuses a multiplication and an addition, as
/// on arm64), so there the TypeScript's control points can differ from these
/// in their last digits.
#[allow(clippy::too_many_arguments)]
fn arc_to_cubics(out: &mut Vec<PathCommand>, x1: f64, y1: f64, rx_in: f64, ry_in: f64, rotation_deg: f64, large: bool, sweep: bool, x2: f64, y2: f64) {
    use core::f64::consts::PI;
    if x1 == x2 && y1 == y2 {
        return; // the arc is omitted
    }
    let mut rx = math::abs(rx_in);
    let mut ry = math::abs(ry_in);
    if rx == 0.0 || ry == 0.0 {
        out.push(PathCommand::L { x: x2, y: y2 });
        return;
    }
    let phi = ((rotation_deg % 360.0) * PI) / 180.0;
    let cos = math::cos(phi);
    let sin = math::sin(phi);
    let dx = (x1 - x2) / 2.0;
    let dy = (y1 - y2) / 2.0;
    let x1p = cos * dx + sin * dy;
    let y1p = -sin * dx + cos * dy;
    let lambda = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry);
    if lambda > 1.0 {
        let k = math::sqrt(lambda);
        rx *= k;
        ry *= k;
    }
    let rx2 = rx * rx;
    let ry2 = ry * ry;
    let num = rx2 * ry2 - rx2 * y1p * y1p - ry2 * x1p * x1p;
    let den = rx2 * y1p * y1p + ry2 * x1p * x1p;
    let mut coef = if den == 0.0 { 0.0 } else { math::sqrt(max(0.0, num / den)) };
    if large == sweep {
        coef = -coef;
    }
    let cxp = (coef * rx * y1p) / ry;
    let cyp = (-coef * ry * x1p) / rx;
    let cx = cos * cxp - sin * cyp + (x1 + x2) / 2.0;
    let cy = sin * cxp + cos * cyp + (y1 + y2) / 2.0;

    let ux = (x1p - cxp) / rx;
    let uy = (y1p - cyp) / ry;
    let vx = (-x1p - cxp) / rx;
    let vy = (-y1p - cyp) / ry;
    let theta1 = math::atan2(uy, ux);
    let mut delta = math::atan2(ux * vy - uy * vx, ux * vx + uy * vy);
    if !sweep && delta > 0.0 {
        delta -= 2.0 * PI;
    } else if sweep && delta < 0.0 {
        delta += 2.0 * PI;
    }

    // NaN when the geometry overflowed: no segment is written then.
    let segments = max(1.0, math::ceil(math::abs(delta) / (PI / 2.0) - 1e-9));
    let step = delta / segments;
    let k = (4.0 / 3.0) * math::tan(step / 4.0);
    let map = |ex: f64, ey: f64| -> (f64, f64) { (cx + rx * cos * ex - ry * sin * ey, cy + rx * sin * ex + ry * cos * ey) };
    let mut t = theta1;
    let mut i = 0.0f64;
    while i < segments {
        let last = i == segments - 1.0;
        let t2 = if last { theta1 + delta } else { t + step };
        let (c1, s1) = (math::cos(t), math::sin(t));
        let (c2, s2) = (math::cos(t2), math::sin(t2));
        let (ax, ay) = map(c1 - k * s1, s1 + k * c1);
        let (bx, by) = map(c2 + k * s2, s2 - k * c2);
        let (ex, ey) = if last { (x2, y2) } else { map(c2, s2) };
        out.push(PathCommand::C { x1: ax, y1: ay, x2: bx, y2: by, x: ex, y: ey });
        t = t2;
        i += 1.0;
    }
}
