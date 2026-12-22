# oef-codec

The Open Embroidery Format (`.oed` designs, `.oef` fonts) in Rust: the
package reader and writer (ZIP, deflate, the manifest, the digests) and the
validator. A port of the TypeScript reference implementation `@threadready/oef`
(`../src`), which stays the reference; a conformance script in ThreadReady's
monorepo holds the two to the same results. The format itself is in
[`../spec/SPEC.md`](../spec/SPEC.md) and at <https://threadready.com/oef>.

Apache-2.0 (LICENSE). Standalone: no dependencies, `no_std` + `alloc`, and
reading never panics on input. Rust 1.83 or later (`rust-version`).

## Depending on it

From crates.io:

```toml
[dependencies]
oef-codec = "0.1"
```

or from the public repository, pinned to a tag:

```toml
[dependencies]
oef-codec = { git = "https://github.com/LambdaCoffieLLC/open-embroidery-format", tag = "<tag>" }
```

A host program needs no feature. In a `no_std` program, bring a
`#[global_allocator]` and a `#[panic_handler]`. The `std` feature only links
std; the error type implements `Display` and `core::error::Error` either way.
Fonts are read on load paths: build this crate at `opt-level = 3` even in a
size-optimised release (`[profile.release.package.oef-codec]`).

## Example

```rust
use oef_codec::package::{read_oef_package, write_oef_package, ReadOptions, ReadReport, WriteOptions};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let bytes = std::fs::read("design.oed")?;

    // Read (strict by default); non-fatal problems land in the report.
    let mut report = ReadReport::default();
    let pkg = read_oef_package(&bytes, &ReadOptions { validate: true, ..Default::default() }, &mut report)?;
    for w in &report.warnings {
        println!("warning: {w}");
    }
    println!("{:?}: {}", pkg.package_type, oef_codec::json::stringify(&pkg.manifest));

    // Write it back.
    let out = write_oef_package(&pkg, &WriteOptions::default())?;
    println!("{} bytes", out.len());
    Ok(())
}
```

`validate::validate_design_document`, `validate_font_document`,
`validate_manifest` and `validate_package` give the issues (severity, JSON
Pointer, message) without reading a file; `package::create_design_package` and
`create_font_package` build a package from a document.

An error's `kind` says which error the TypeScript throws at the same place
and its message is the TypeScript's, character for character.
`ReadReport::unportable` marks the few results only a JavaScript engine can
give (a JavaScript host then runs the TypeScript instead).
