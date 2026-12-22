// SPDX-License-Identifier: Apache-2.0
//! `errors.ts`, and every other error the TypeScript package throws.
//!
//! One error type for the whole crate. `kind` says which JavaScript class the
//! TypeScript throws at the same place, `message` is its message, character
//! for character.

use alloc::string::String;

/// The JavaScript class the TypeScript throws.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ErrorKind {
    /// `throw new Error(...)`.
    Error,
    /// `throw new RangeError(...)`.
    Range,
    /// A `TypeError` the JavaScript engine raises itself (`Object.entries(null)`,
    /// `x.map` on something that is not an array), or a result only a
    /// JavaScript value can hold (half a surrogate pair). The message is not
    /// the engine's: only the kind can be compared. A JavaScript host runs the
    /// TypeScript instead when it sees this kind.
    Type,
    /// `OefError` (`errors.ts`): a package that cannot be read or written.
    Oef,
    /// `ZipError` (`zip.ts`), an `OefError`: an archive the reader refuses or
    /// the writer cannot write.
    Zip,
    /// `OefValidationError` (`package.ts`), an `OefError`: `readOefPackage(...,
    /// { validate: true })` found errors. The issues are in the read report.
    Validation,
}

/// What the TypeScript would have thrown.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct OefError {
    pub kind: ErrorKind,
    pub message: String,
}

pub type Result<T> = core::result::Result<T, OefError>;

impl OefError {
    pub fn new(kind: ErrorKind, message: impl Into<String>) -> Self {
        OefError { kind, message: message.into() }
    }
    /// `new OefError(message)`.
    pub fn oef(message: impl Into<String>) -> Self {
        Self::new(ErrorKind::Oef, message)
    }
    /// `new ZipError(message)`.
    pub fn zip(message: impl Into<String>) -> Self {
        Self::new(ErrorKind::Zip, message)
    }
    /// `new Error(message)`.
    pub fn error(message: impl Into<String>) -> Self {
        Self::new(ErrorKind::Error, message)
    }
    /// `new RangeError(message)`.
    pub fn range(message: impl Into<String>) -> Self {
        Self::new(ErrorKind::Range, message)
    }
    /// A `TypeError` of the JavaScript engine's own.
    pub fn type_error(message: impl Into<String>) -> Self {
        Self::new(ErrorKind::Type, message)
    }

    /// The error's `name` in JavaScript.
    pub fn name(&self) -> &'static str {
        match self.kind {
            ErrorKind::Error => "Error",
            ErrorKind::Range => "RangeError",
            ErrorKind::Type => "TypeError",
            ErrorKind::Oef => "OefError",
            ErrorKind::Zip => "ZipError",
            ErrorKind::Validation => "OefValidationError",
        }
    }

    /// `error instanceof OefError`: `OefError` and its subclasses.
    pub fn is_oef(&self) -> bool {
        matches!(self.kind, ErrorKind::Oef | ErrorKind::Zip | ErrorKind::Validation)
    }
}

impl core::fmt::Display for OefError {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.write_str(&self.message)
    }
}

// core::error::Error (Rust 1.81), so `?` into `Box<dyn Error>` works without std.
impl core::error::Error for OefError {}
