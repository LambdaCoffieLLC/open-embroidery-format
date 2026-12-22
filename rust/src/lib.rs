// SPDX-License-Identifier: Apache-2.0
//! Open Embroidery Format (`.oed` designs, `.oef` fonts): reader, writer and
//! validator. A Rust port of the TypeScript reference implementation,
//! `@threadready/oef`, which remains the reference; a conformance script holds
//! the two to the same results. The format: <https://threadready.com/oef>.
//!
//! Standalone by design, like the TypeScript package: no dependency on any
//! other crate. `no_std` + `alloc`. Never panics on input.

#![cfg_attr(not(any(test, feature = "std")), no_std)]

extern crate alloc;

pub mod json;

// The package layer.
pub mod deflate;
pub mod digest;
pub mod errors;
pub mod extensions;
pub mod inflate;
pub mod jcs;
pub mod package;
pub mod sha256;
pub mod utf8;
pub mod zip;

// The model layer.
pub mod packed;
pub mod path_data;
pub mod shape;
pub mod stitch_program;
pub mod validate;
