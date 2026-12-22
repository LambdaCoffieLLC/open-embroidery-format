// SPDX-License-Identifier: Apache-2.0
//! Numbers as path data writes and reads them: `Number(x.toFixed(digits))`
//! and `Number(text)` for a decimal literal.

use alloc::format;
use alloc::string::String;
use alloc::vec::Vec;

/// `Number(x.toFixed(digits))` for a finite `x` with |x| < 1e21: `x` rounded
/// to `digits` decimal places, a tie going away from zero (ECMAScript picks
/// the larger `n` for the magnitude), as the nearest double.
pub fn round_to_decimals(x: f64, digits: u32) -> f64 {
    if x == 0.0 {
        return x;
    }
    let bits = x.to_bits();
    let negative = (bits >> 63) != 0;
    let biased = ((bits >> 52) & 0x7ff) as i32;
    let fraction = bits & 0x000f_ffff_ffff_ffff;
    let mantissa = if biased == 0 { fraction } else { fraction | (1 << 52) };
    // The value is mantissa * 2^exponent, so its decimal expansion ends
    // after exactly `-lowest` places (none when `lowest >= 0`).
    let exponent = biased.max(1) - 1075;
    let lowest = exponent + mantissa.trailing_zeros() as i32;
    let places = if lowest >= 0 { 0 } else { (-lowest) as usize };
    if places <= digits as usize {
        return x; // nothing to round off
    }
    // The exact expansion, then round by hand: `{:.N}` rounds a tie to even.
    let magnitude = f64::from_bits(bits & 0x7fff_ffff_ffff_ffff);
    let exact = format!("{:.*}", places, magnitude);
    let (int_part, frac_part) = exact.split_once('.').unwrap_or((exact.as_str(), ""));
    let keep = digits as usize;
    let mut kept: Vec<u8> = Vec::with_capacity(int_part.len() + keep + 1);
    kept.extend_from_slice(int_part.as_bytes());
    kept.extend_from_slice(&frac_part.as_bytes()[..keep]);
    let round_up = frac_part.as_bytes().get(keep).is_some_and(|d| *d >= b'5');
    if round_up {
        let mut i = kept.len();
        loop {
            if i == 0 {
                kept.insert(0, b'1');
                break;
            }
            i -= 1;
            if kept[i] == b'9' {
                kept[i] = b'0';
            } else {
                kept[i] += 1;
                break;
            }
        }
    }
    let int_len = kept.len() - keep;
    let mut text = String::with_capacity(kept.len() + 2);
    if negative {
        text.push('-');
    }
    for (i, d) in kept.iter().enumerate() {
        if i == int_len {
            text.push('.');
        }
        text.push(*d as char);
    }
    text.parse::<f64>().unwrap_or(x)
}

/// `Number(text)` for a decimal literal given in parts: the nearest double
/// (an infinity when it is out of range). `int_digits` and `frac_digits` are
/// ASCII digits (either may be empty, not both); `exponent` is the digits
/// after `e`, with their sign.
pub fn decimal_to_number(negative: bool, int_digits: &str, frac_digits: &str, exponent: Option<(bool, &str)>) -> f64 {
    let mut text = String::with_capacity(int_digits.len() + frac_digits.len() + 8);
    if negative {
        text.push('-');
    }
    text.push_str(if int_digits.is_empty() { "0" } else { int_digits });
    if !frac_digits.is_empty() {
        text.push('.');
        text.push_str(frac_digits);
    }
    if let Some((exp_negative, digits)) = exponent {
        text.push('e');
        if exp_negative {
            text.push('-');
        }
        // An exponent too long for the parser is out of range either way.
        let digits = digits.trim_start_matches('0');
        if digits.len() > 9 {
            let zero = int_digits.bytes().chain(frac_digits.bytes()).all(|d| d == b'0');
            let value = if zero || exp_negative { 0.0 } else { f64::INFINITY };
            return if negative { -value } else { value };
        }
        text.push_str(if digits.is_empty() { "0" } else { digits });
    }
    text.parse::<f64>().unwrap_or(f64::NAN)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rounds_as_to_fixed_does() {
        // Ties go away from zero: `(2.5).toFixed(0)` is "3", `(0.125).toFixed(2)` is "0.13".
        assert_eq!(round_to_decimals(2.5, 0), 3.0);
        assert_eq!(round_to_decimals(-2.5, 0), -3.0);
        assert_eq!(round_to_decimals(0.125, 2), 0.13);
        assert_eq!(round_to_decimals(0.375, 2), 0.38);
        // Not ties: the double below 1.005 and the one above 8.345.
        assert_eq!(round_to_decimals(1.005, 2), 1.0);
        assert_eq!(round_to_decimals(8.345, 2), 8.35);
        assert_eq!(round_to_decimals(0.999, 2), 1.0);
        assert_eq!(round_to_decimals(999.9996, 3), 1000.0);
        assert_eq!(round_to_decimals(1e-7, 3), 0.0);
        assert_eq!(round_to_decimals(-1e-7, 3).to_bits(), (-0.0f64).to_bits());
        assert_eq!(round_to_decimals(5e-324, 100), 0.0);
        assert_eq!(round_to_decimals(123.456, 100), 123.456);
        assert_eq!(round_to_decimals(123456789012345680000.0, 2), 123456789012345680000.0);
    }

    #[test]
    fn reads_decimal_literals() {
        assert_eq!(decimal_to_number(false, "5", "", None), 5.0);
        assert_eq!(decimal_to_number(true, "", "5", None), -0.5);
        assert_eq!(decimal_to_number(false, "1", "5", Some((false, "3"))), 1500.0);
        assert_eq!(decimal_to_number(false, "1", "", Some((true, "0000000000002"))), 0.01);
        assert_eq!(decimal_to_number(false, "1", "", Some((false, "99999999999"))), f64::INFINITY);
        assert_eq!(decimal_to_number(true, "1", "", Some((true, "99999999999"))).to_bits(), (-0.0f64).to_bits());
        assert_eq!(decimal_to_number(false, "0", "000", Some((false, "99999999999"))), 0.0);
    }
}
