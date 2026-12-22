// SPDX-License-Identifier: Apache-2.0
//! `Math.sin`, `Math.cos`, `Math.tan`, `Math.atan2`, `Math.sqrt` and
//! `Math.ceil` as V8 computes them, for the arc conversion in
//! `parse_svg_path_data`: the control points of an arc are printed in their
//! shortest round-trip form, so the last bit of each result is visible.
//!
//! V8 implements the trigonometric functions with the algorithms of fdlibm
//! 5.3 (Sun's freely distributable libm). These are those algorithms, written
//! out again in Rust: the constants are the published ones, given by their
//! bit patterns. `core` has no floating-point maths without `std`, and this
//! crate has no dependencies.
//!
//! Arguments here never exceed a few turns (a rotation is taken modulo 360
//! degrees, angles come from `atan2`), so the reduction for huge arguments
//! (|x| > 2^19 * pi/2, fdlibm's `__kernel_rem_pio2`) is not ported: such an
//! argument is reduced by the medium-size method, with less accuracy.

#![allow(clippy::excessive_precision, clippy::many_single_char_names)]

#[inline]
fn hi(x: f64) -> i32 {
    (x.to_bits() >> 32) as u32 as i32
}

#[inline]
fn lo(x: f64) -> u32 {
    x.to_bits() as u32
}

#[inline]
fn from_words(hi: u32, lo: u32) -> f64 {
    f64::from_bits(((hi as u64) << 32) | lo as u64)
}

#[inline]
fn with_low_zero(x: f64) -> f64 {
    f64::from_bits(x.to_bits() & 0xffff_ffff_0000_0000)
}

const fn c(hi: u32, lo: u32) -> f64 {
    f64::from_bits(((hi as u64) << 32) | lo as u64)
}

/// `(int)x` for a small `x`.
#[inline]
fn is_tiny_int_zero(x: f64) -> bool {
    (x as i32) == 0
}

// ── sin / cos kernels on [-pi/4, pi/4] ──

const S1: f64 = c(0xBFC55555, 0x55555549);
const S2: f64 = c(0x3F811111, 0x1110F8A6);
const S3: f64 = c(0xBF2A01A0, 0x19C161D5);
const S4: f64 = c(0x3EC71DE3, 0x57B1FE7D);
const S5: f64 = c(0xBE5AE5E6, 0x8A2B9CEB);
const S6: f64 = c(0x3DE5D93A, 0x5ACFD57C);

fn kernel_sin(x: f64, y: f64, iy: i32) -> f64 {
    let ix = hi(x) & 0x7fffffff;
    if ix < 0x3e400000 && is_tiny_int_zero(x) {
        return x;
    }
    let z = x * x;
    let v = z * x;
    let r = S2 + z * (S3 + z * (S4 + z * (S5 + z * S6)));
    if iy == 0 {
        x + v * (S1 + z * r)
    } else {
        x - ((z * (0.5 * y - v * r) - y) - v * S1)
    }
}

const C1: f64 = c(0x3FA55555, 0x5555554C);
const C2: f64 = c(0xBF56C16C, 0x16C15177);
const C3: f64 = c(0x3EFA01A0, 0x19CB1590);
const C4: f64 = c(0xBE927E4F, 0x809C52AD);
const C5: f64 = c(0x3E21EE9E, 0xBDB4B1C4);
const C6: f64 = c(0xBDA8FAE9, 0xBE8838D4);

fn kernel_cos(x: f64, y: f64) -> f64 {
    let ix = hi(x) & 0x7fffffff;
    if ix < 0x3e400000 && is_tiny_int_zero(x) {
        return 1.0;
    }
    let z = x * x;
    let r = z * (C1 + z * (C2 + z * (C3 + z * (C4 + z * (C5 + z * C6)))));
    if ix < 0x3FD33333 {
        1.0 - (0.5 * z - (z * r - x * y))
    } else {
        let qx = if ix > 0x3fe90000 { 0.28125 } else { from_words((ix - 0x00200000) as u32, 0) };
        let hz = 0.5 * z - qx;
        let a = 1.0 - qx;
        a - (hz - (z * r - x * y))
    }
}

// ── Reduction modulo pi/2 ──

const INVPIO2: f64 = c(0x3FE45F30, 0x6DC9C883);
const PIO2_1: f64 = c(0x3FF921FB, 0x54400000);
const PIO2_1T: f64 = c(0x3DD0B461, 0x1A626331);
const PIO2_2: f64 = c(0x3DD0B461, 0x1A600000);
const PIO2_2T: f64 = c(0x3BA3198A, 0x2E037073);
const PIO2_3: f64 = c(0x3BA3198A, 0x2E000000);
const PIO2_3T: f64 = c(0x397B839A, 0x252049C1);

const NPIO2_HW: [i32; 32] = [
    0x3FF921FB, 0x400921FB, 0x4012D97C, 0x401921FB, 0x401F6A7A, 0x4022D97C, 0x4025FDBB, 0x402921FB, 0x402C463A, 0x402F6A7A,
    0x4031475C, 0x4032D97C, 0x40346B9C, 0x4035FDBB, 0x40378FDB, 0x403921FB, 0x403AB41B, 0x403C463A, 0x403DD85A, 0x403F6A7A,
    0x40407E4C, 0x4041475C, 0x4042106C, 0x4042D97C, 0x4043A28C, 0x40446B9C, 0x404534AC, 0x4045FDBB, 0x4046C6CB, 0x40478FDB,
    0x404858EB, 0x404921FB,
];

/// `x` as `n * pi/2 + (y0 + y1)`, |y0 + y1| <= pi/4. Returns `(n, y0, y1)`.
fn rem_pio2(x: f64) -> (i32, f64, f64) {
    let hx = hi(x);
    let ix = hx & 0x7fffffff;
    if ix <= 0x3fe921fb {
        return (0, x, 0.0);
    }
    if ix < 0x4002d97c {
        // |x| < 3pi/4: n = +-1.
        if hx > 0 {
            let mut z = x - PIO2_1;
            if ix != 0x3ff921fb {
                let y0 = z - PIO2_1T;
                return (1, y0, (z - y0) - PIO2_1T);
            }
            z -= PIO2_2;
            let y0 = z - PIO2_2T;
            return (1, y0, (z - y0) - PIO2_2T);
        }
        let mut z = x + PIO2_1;
        if ix != 0x3ff921fb {
            let y0 = z + PIO2_1T;
            return (-1, y0, (z - y0) + PIO2_1T);
        }
        z += PIO2_2;
        let y0 = z + PIO2_2T;
        return (-1, y0, (z - y0) + PIO2_2T);
    }
    if ix >= 0x7ff00000 {
        return (0, f64::NAN, f64::NAN);
    }
    // Medium size (fdlibm: |x| <= 2^19 * pi/2; see the module comment for larger ones).
    let t = abs(x);
    let n_f = t * INVPIO2 + 0.5;
    let n: i32 = if n_f < 2147483647.0 { n_f as i32 } else { 2147483647 };
    let fnn = n as f64;
    let mut r = t - fnn * PIO2_1;
    let mut w = fnn * PIO2_1T;
    let y0 = if (1..32).contains(&n) && ix != NPIO2_HW[(n - 1) as usize] {
        r - w
    } else {
        let j = ix >> 20;
        let mut y = r - w;
        let mut i = j - ((hi(y) >> 20) & 0x7ff);
        if i > 16 {
            let t2 = r;
            w = fnn * PIO2_2;
            r = t2 - w;
            w = fnn * PIO2_2T - ((t2 - r) - w);
            y = r - w;
            i = j - ((hi(y) >> 20) & 0x7ff);
            if i > 49 {
                let t3 = r;
                w = fnn * PIO2_3;
                r = t3 - w;
                w = fnn * PIO2_3T - ((t3 - r) - w);
                y = r - w;
            }
        }
        y
    };
    let y1 = (r - y0) - w;
    if hx < 0 {
        (n.wrapping_neg(), -y0, -y1)
    } else {
        (n, y0, y1)
    }
}

pub fn sin(x: f64) -> f64 {
    let ix = hi(x) & 0x7fffffff;
    if ix <= 0x3fe921fb {
        return kernel_sin(x, 0.0, 0);
    }
    if ix >= 0x7ff00000 {
        return f64::NAN; // an infinity or NaN
    }
    let (n, y0, y1) = rem_pio2(x);
    match n & 3 {
        0 => kernel_sin(y0, y1, 1),
        1 => kernel_cos(y0, y1),
        2 => -kernel_sin(y0, y1, 1),
        _ => -kernel_cos(y0, y1),
    }
}

pub fn cos(x: f64) -> f64 {
    let ix = hi(x) & 0x7fffffff;
    if ix <= 0x3fe921fb {
        return kernel_cos(x, 0.0);
    }
    if ix >= 0x7ff00000 {
        return f64::NAN; // an infinity or NaN
    }
    let (n, y0, y1) = rem_pio2(x);
    match n & 3 {
        0 => kernel_cos(y0, y1),
        1 => -kernel_sin(y0, y1, 1),
        2 => -kernel_cos(y0, y1),
        _ => kernel_sin(y0, y1, 1),
    }
}

// ── tan ──

const T: [f64; 13] = [
    c(0x3FD55555, 0x55555563),
    c(0x3FC11111, 0x1110FE7A),
    c(0x3FABA1BA, 0x1BB341FE),
    c(0x3F9664F4, 0x8406D637),
    c(0x3F8226E3, 0xE96E8493),
    c(0x3F6D6D22, 0xC9560328),
    c(0x3F57DBC8, 0xFEE08315),
    c(0x3F4344D8, 0xF2F26501),
    c(0x3F3026F7, 0x1A8D1068),
    c(0x3F147E88, 0xA03792A6),
    c(0x3F12B80F, 0x32F0A7E9),
    c(0xBEF375CB, 0xDB605373),
    c(0x3EFB2A70, 0x74BF7AD4),
];
const PIO4: f64 = c(0x3FE921FB, 0x54442D18);
const PIO4LO: f64 = c(0x3C81A626, 0x33145C07);

fn kernel_tan(x_in: f64, y_in: f64, iy: i32) -> f64 {
    let mut x = x_in;
    let mut y = y_in;
    let hx = hi(x);
    let ix = hx & 0x7fffffff;
    if ix < 0x3e300000 && is_tiny_int_zero(x) {
        if ((ix as u32 | lo(x)) | (iy + 1) as u32) == 0 {
            return 1.0 / abs(x);
        }
        if iy == 1 {
            return x;
        }
        // -1 / (x + y), carefully.
        let w = x + y;
        let z = with_low_zero(w);
        let v = y - (z - x);
        let a = -1.0 / w;
        let t = with_low_zero(a);
        let s = 1.0 + t * z;
        return t + a * (s + t * v);
    }
    if ix >= 0x3FE59428 {
        if hx < 0 {
            x = -x;
            y = -y;
        }
        let z = PIO4 - x;
        let w = PIO4LO - y;
        x = z + w;
        y = 0.0;
    }
    let z = x * x;
    let w = z * z;
    let mut r = T[1] + w * (T[3] + w * (T[5] + w * (T[7] + w * (T[9] + w * T[11]))));
    let v = z * (T[2] + w * (T[4] + w * (T[6] + w * (T[8] + w * (T[10] + w * T[12])))));
    let s = z * x;
    r = y + z * (s * (r + v) + y);
    r += T[0] * s;
    let w = x + r;
    if ix >= 0x3FE59428 {
        let v = iy as f64;
        return (1 - ((hx >> 30) & 2)) as f64 * (v - 2.0 * (x - (w * w / (w + v) - r)));
    }
    if iy == 1 {
        return w;
    }
    // -1 / (x + r), accurately.
    let z = with_low_zero(w);
    let v = r - (z - x);
    let a = -1.0 / w;
    let t = with_low_zero(a);
    let s = 1.0 + t * z;
    t + a * (s + t * v)
}

pub fn tan(x: f64) -> f64 {
    let ix = hi(x) & 0x7fffffff;
    if ix <= 0x3fe921fb {
        return kernel_tan(x, 0.0, 1);
    }
    if ix >= 0x7ff00000 {
        return f64::NAN; // an infinity or NaN
    }
    let (n, y0, y1) = rem_pio2(x);
    kernel_tan(y0, y1, 1 - ((n & 1) << 1))
}

// ── atan / atan2 ──

const ATANHI: [f64; 4] = [c(0x3FDDAC67, 0x0561BB4F), c(0x3FE921FB, 0x54442D18), c(0x3FEF730B, 0xD281F69B), c(0x3FF921FB, 0x54442D18)];
const ATANLO: [f64; 4] = [c(0x3C7A2B7F, 0x222F65E2), c(0x3C81A626, 0x33145C07), c(0x3C700788, 0x7AF0CBBD), c(0x3C91A626, 0x33145C07)];
const AT: [f64; 11] = [
    c(0x3FD55555, 0x5555550D),
    c(0xBFC99999, 0x9998EBC4),
    c(0x3FC24924, 0x920083FF),
    c(0xBFBC71C6, 0xFE231671),
    c(0x3FB745CD, 0xC54C206E),
    c(0xBFB3B0F2, 0xAF749A6D),
    c(0x3FB10D66, 0xA0D03D51),
    c(0xBFADDE2D, 0x52DEFD9A),
    c(0x3FA97B4B, 0x24760DEB),
    c(0xBFA2B444, 0x2C6A6C2F),
    c(0x3F90AD3A, 0xE322DA11),
];

pub fn atan(x_in: f64) -> f64 {
    let mut x = x_in;
    let hx = hi(x);
    let ix = hx & 0x7fffffff;
    if ix >= 0x44100000 {
        // |x| >= 2^66
        if ix > 0x7ff00000 || (ix == 0x7ff00000 && lo(x) != 0) {
            return x + x;
        }
        return if hx > 0 { ATANHI[3] + ATANLO[3] } else { -ATANHI[3] - ATANLO[3] };
    }
    let id: i32;
    if ix < 0x3fdc0000 {
        // |x| < 0.4375
        if ix < 0x3e200000 {
            return x; // |x| < 2^-29
        }
        id = -1;
    } else {
        x = abs(x);
        if ix < 0x3ff30000 {
            if ix < 0x3fe60000 {
                id = 0;
                x = (2.0 * x - 1.0) / (2.0 + x);
            } else {
                id = 1;
                x = (x - 1.0) / (x + 1.0);
            }
        } else if ix < 0x40038000 {
            id = 2;
            x = (x - 1.5) / (1.0 + 1.5 * x);
        } else {
            id = 3;
            x = -1.0 / x;
        }
    }
    let z = x * x;
    let w = z * z;
    let s1 = z * (AT[0] + w * (AT[2] + w * (AT[4] + w * (AT[6] + w * (AT[8] + w * AT[10])))));
    let s2 = w * (AT[1] + w * (AT[3] + w * (AT[5] + w * (AT[7] + w * AT[9]))));
    if id < 0 {
        return x - x * (s1 + s2);
    }
    let i = id as usize;
    let z = ATANHI[i] - ((x * (s1 + s2) - ATANLO[i]) - x);
    if hx < 0 {
        -z
    } else {
        z
    }
}

const TINY: f64 = 1.0e-300;
const PI_O_4: f64 = c(0x3FE921FB, 0x54442D18);
const PI_O_2: f64 = c(0x3FF921FB, 0x54442D18);
const PI: f64 = c(0x400921FB, 0x54442D18);
const PI_LO: f64 = c(0x3CA1A626, 0x33145C07);

pub fn atan2(y: f64, x: f64) -> f64 {
    let hx = hi(x);
    let lx = lo(x);
    let ix = hx & 0x7fffffff;
    let hy = hi(y);
    let ly = lo(y);
    let iy = hy & 0x7fffffff;
    if x.is_nan() || y.is_nan() {
        return x + y;
    }
    if ((hx.wrapping_sub(0x3ff00000)) as u32 | lx) == 0 {
        return atan(y); // x = 1.0
    }
    let m = ((hy >> 31) & 1) | ((hx >> 30) & 2); // 2 * sign(x) + sign(y)
    if (iy as u32 | ly) == 0 {
        return match m {
            0 | 1 => y,
            2 => PI + TINY,
            _ => -PI - TINY,
        };
    }
    if (ix as u32 | lx) == 0 {
        return if hy < 0 { -PI_O_2 - TINY } else { PI_O_2 + TINY };
    }
    if ix == 0x7ff00000 {
        if iy == 0x7ff00000 {
            return match m {
                0 => PI_O_4 + TINY,
                1 => -PI_O_4 - TINY,
                2 => 3.0 * PI_O_4 + TINY,
                _ => -3.0 * PI_O_4 - TINY,
            };
        }
        return match m {
            0 => 0.0,
            1 => -0.0,
            2 => PI + TINY,
            _ => -PI - TINY,
        };
    }
    if iy == 0x7ff00000 {
        return if hy < 0 { -PI_O_2 - TINY } else { PI_O_2 + TINY };
    }
    let k = (iy - ix) >> 20;
    let z = if k > 60 {
        PI_O_2 + 0.5 * PI_LO
    } else if hx < 0 && k < -60 {
        0.0
    } else {
        atan(abs(y / x))
    };
    match m {
        0 => z,
        1 => -z,
        2 => PI - (z - PI_LO),
        _ => (z - PI_LO) - PI,
    }
}

// ── The rest ──

#[inline]
pub fn abs(x: f64) -> f64 {
    f64::from_bits(x.to_bits() & 0x7fff_ffff_ffff_ffff)
}

/// `Math.trunc`.
pub fn trunc(x: f64) -> f64 {
    let bits = x.to_bits();
    let e = ((bits >> 52) & 0x7ff) as i32 - 1023;
    if e >= 52 {
        return x; // an integer already, an infinity or NaN
    }
    if e < 0 {
        return f64::from_bits(bits & 0x8000_0000_0000_0000); // +-0
    }
    f64::from_bits(bits & !((1u64 << (52 - e)) - 1))
}

/// `Math.ceil`.
pub fn ceil(x: f64) -> f64 {
    let t = trunc(x);
    if t < x {
        t + 1.0
    } else if t == 0.0 && x < 0.0 {
        -0.0
    } else {
        t
    }
}

/// `Math.floor`.
pub fn floor(x: f64) -> f64 {
    let t = trunc(x);
    if t > x {
        t - 1.0
    } else {
        t
    }
}

/// `Math.sqrt`: the correctly rounded square root (IEEE 754 defines one result).
pub fn sqrt(x: f64) -> f64 {
    if x.is_nan() || x < 0.0 {
        return f64::NAN;
    }
    if x == 0.0 || x == f64::INFINITY {
        return x;
    }
    // x = m * 2^e with m an integer below 2^53; make e even and m in [2^104, 2^106),
    // so the integer square root has 53 bits; then round to nearest.
    let bits = x.to_bits();
    let mut e = ((bits >> 52) & 0x7ff) as i32;
    let mut m = bits & 0x000f_ffff_ffff_ffff;
    if e == 0 {
        // Subnormal: normalise.
        let shift = m.leading_zeros() as i32 - 11;
        m <<= shift;
        e = 1 - shift;
    } else {
        m |= 1 << 52;
    }
    e -= 1075; // x = m * 2^e
    let mut big = (m as u128) << 52; // m * 2^52, in [2^104, 2^105)
    e -= 52;
    if e & 1 != 0 {
        big <<= 1;
        e -= 1;
    }
    // Integer square root of `big` (in [2^52, 2^53)), bit by bit.
    let mut root: u128 = 0;
    let mut rem: u128 = big;
    let mut bit: u128 = 1 << 104;
    while bit > rem {
        bit >>= 2;
    }
    while bit != 0 {
        if rem >= root + bit {
            rem -= root + bit;
            root = (root >> 1) + bit;
        } else {
            root >>= 1;
        }
        bit >>= 2;
    }
    // root = floor(sqrt(big)); the exact root is root + f with f in [0, 1):
    // round up when f > 1/2, that is when rem > root (a tie cannot happen).
    let mut r = root as u64;
    if rem > root {
        r += 1;
    }
    // r is in [2^52, 2^53]; the value is r * 2^(e/2).
    let half_e = e / 2;
    let value = r as f64; // exact
    scale_by_power_of_two(value, half_e)
}

fn scale_by_power_of_two(value: f64, exp: i32) -> f64 {
    // The result of a square root is never subnormal or infinite, so the
    // exponent can be added directly.
    let bits = value.to_bits();
    let e = ((bits >> 52) & 0x7ff) as i64 + exp as i64;
    f64::from_bits((bits & 0x800f_ffff_ffff_ffff) | ((e as u64 & 0x7ff) << 52))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// fdlibm evaluated as written (no fused multiply-add): the values V8 gives on x86-64.
    #[test]
    fn trigonometry_to_the_last_bit() {
        assert_eq!(sin(0.44874032959342003), 0.4338309227486926);
        assert_eq!(sin(-2.4085543677521746), -0.6691306063588583);
        assert_eq!(cos(5.462880558742251), 0.6819983600624979);
        assert_eq!(cos(-0.9250245035569946), 0.6018150231520483);
        assert_eq!(atan2(0.17402578610926867, 0.4785247538238764), 0.3488019827391524);
        assert_eq!(sin(core::f64::consts::PI), 1.2246467991473532e-16);
        assert_eq!(cos(core::f64::consts::PI), -1.0);
        assert_eq!(tan(core::f64::consts::FRAC_PI_4), 0.9999999999999999);
        assert_eq!(atan2(1.0, 1.0), core::f64::consts::FRAC_PI_4);
        assert_eq!(atan2(0.0, -1.0), core::f64::consts::PI);
        assert_eq!(atan2(-0.0, -1.0), -core::f64::consts::PI);
        assert!(sin(f64::INFINITY).is_nan() && cos(f64::NAN).is_nan() && tan(f64::NEG_INFINITY).is_nan());
        assert_eq!(sin(-0.0).to_bits(), (-0.0f64).to_bits());
    }

    #[test]
    fn square_roots_are_correctly_rounded() {
        for x in [0.0, 1.0, 2.0, 3.0, 4.0, 0.5, 1e-310, 5e-324, 1e308, 1.7976931348623157e308, 123456.789, 2.2250738585072014e-308, 9007199254740993.0] {
            assert_eq!(sqrt(x).to_bits(), f64::sqrt(x).to_bits(), "sqrt({})", x);
        }
        let mut state = 0x9e3779b97f4a7c15u64;
        for _ in 0..20000 {
            state ^= state << 13;
            state ^= state >> 7;
            state ^= state << 17;
            let x = f64::from_bits(state & 0x7fff_ffff_ffff_ffff);
            if x.is_finite() {
                assert_eq!(sqrt(x).to_bits(), x.sqrt().to_bits(), "sqrt({:e})", x);
            }
        }
        assert!(sqrt(-1.0).is_nan());
        assert_eq!(sqrt(f64::INFINITY), f64::INFINITY);
        assert_eq!(sqrt(-0.0).to_bits(), (-0.0f64).to_bits());
    }

    #[test]
    fn rounding_to_integers() {
        for x in [0.0, -0.0, 0.5, -0.5, 1.5, -1.5, 2.0, -2.0, 1e300, -1e300, 4503599627370495.5, 0.9999999999999999, -0.9999999999999999] {
            assert_eq!(ceil(x).to_bits(), f64::ceil(x).to_bits(), "ceil({})", x);
            assert_eq!(floor(x).to_bits(), f64::floor(x).to_bits(), "floor({})", x);
            assert_eq!(trunc(x).to_bits(), f64::trunc(x).to_bits(), "trunc({})", x);
        }
        assert!(ceil(f64::NAN).is_nan());
    }
}
