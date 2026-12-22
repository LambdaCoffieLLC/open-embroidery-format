# Implementing the Open Embroidery Format

A short guide for adding `.oed` and `.oef` support to an embroidery program or
library, in any language. It is informative: [`spec/SPEC.md`](./spec/SPEC.md)
is the normative text, and every step below links to the section it comes from.

Anyone may implement OEF, in open or closed software, without payment or
permission. The specification is CC BY 4.0, and the code and schemas are
Apache-2.0.

## The format in one paragraph

An OEF file is a ZIP whose first entry, `mimetype`, says what it is. Its
`manifest.json` names the main JSON document: `design.json` in an `.oed`
design, or `font.json` in an `.oef` font. A design is a list of embroidery
**objects** (runs, satin columns, fills, appliqué, lettering, groups and blocks of
imported stitches). Each object usually carries its generated **stitches** as a
cache, so a program that cannot generate stitches can still sew it. A font is a
list of **glyphs**, each made of objects, of stitches digitized at fixed sizes,
or both. Stitches are **stitch programs**, lists of ops (`stitch`, `jump`,
`trim`, `color`, `stop`, `sequin`). Large ones are stored packed in a binary
part, `stitches.bin`. Nothing is encrypted.

## Choose a level of support

| Level | What you read | What it needs | Spec |
|---|---|---|---|
| **1. Stitch reader** | a design's stored stitches; a font's stitch glyphs | ZIP, JSON, the packed-program decoder | §2, §5, §8.3, §8.4, §9.5 |
| **2. Stitch writer** | write any machine file you read as an `.oed` | ZIP writer, JSON | §2, §3, §5, §8.4 |
| **3. Object reader** | re-sew objects at any size, with your own generator | path data, transforms, object parameters | §4, §6, §9.7 |
| **4. Editor** | open, change and save, keeping what you don't understand | digests (JCS + SHA-256), cache rules | §4.8, §5.4, §7.3, §10.2 |

Most libraries that convert between machine formats need levels 1 and 2. That
is about 200 lines, as in the Python example below.

## Reading, step by step

1. **Identify the file** ([§2.2](./spec/SPEC.md#22-the-mimetype-entry)). Bytes
   30 to 37 are `mimetype`, and the media type starts at byte 38:
   `application/vnd.oef.design+zip` or `application/vnd.oef.font+zip`. You
   don't need to unzip anything to tell an OEF file from another ZIP.
2. **Open the ZIP through its central directory** ([§2.1](./spec/SPEC.md#21-container)).
   Entries are stored or deflated, never encrypted, and never ZIP64. Refuse
   unsafe names (`..`, a leading `/`). Files are untrusted
   ([§12](./spec/SPEC.md#12-security-considerations)): before inflating
   anything, bound each entry's size and the package's total, and refuse
   implausible compression ratios. The reference implementation allows
   256 MiB an entry, 1 GiB in all, and a ratio of 1000 for entries over 1 MiB.
3. **Read `manifest.json`** ([§2.4](./spec/SPEC.md#24-manifestjson)). Check
   that `oef` has a major version you implement
   ([§2.5](./spec/SPEC.md#25-versioning)), and that `type` agrees with
   `mimetype`. Then read `document`. `metadata.json` has the title, the
   designer and the **licence**: show it to the user
   ([§3](./spec/SPEC.md#3-metadata)).
4. **Expand packed programs** ([§5.5](./spec/SPEC.md#55-packed-programs)).
   A program with `packed: { part, offset, length }` in place of `ops` is a
   byte range of `stitches.bin`. That range holds records: a tag byte, then
   LEB128 varints. Points are zigzag-encoded differences from the previous
   point. The decoder is about 40 lines.
5. **Convert units** ([§4.1](./spec/SPEC.md#41-units)). Every length is in
   document units: `mm = value / unitsPerMm`. Most machine-derived files use
   `unitsPerMm: 10` (0.1 mm). **y grows down** ([§4.2](./spec/SPEC.md#42-coordinates-and-angles)).
6. **Sew a design** ([§8.3](./spec/SPEC.md#83-what-to-sew)):
   - If the design has a top-level `stitches` program and it is current (its
     `sourceDigest` matches the design digest), that is the whole design.
   - Otherwise walk the top-level `objects` in order and skip `hidden` ones.
     Take each object's `stitches`: a cache, already in document coordinates.
     A `stitches`-type object is different: its program is in its local
     frame, so apply its `transform`.
   - Join them as §8.3 says. Add a `color` op where the thread changes.
     Between objects, jump from where the last one ended to where the next
     one starts. Trim before the jump when the previous object has
     `trimAfter`, or when the jump is longer than `machine.trimJumpLength`.
     Add a `stop` after the jump for `stopBefore`. A `stitches`-type object
     is joined as it is: its program says how it starts.
   - An object with no stitches needs a stitch generator (level 3). A
     stitch-only reader skips it and warns.
   - Ops you don't know: skip them and warn ([§5.1](./spec/SPEC.md#51-operations)).
     Members you don't know: ignore them.
7. **Set text in a stitch font** ([§9.5](./spec/SPEC.md#95-stitch-glyphs), [§9.6](./spec/SPEC.md#96-setting-text)).
   Pick the stitch size whose `height` is nearest the requested size by
   ratio, scale it within its `scaleRange`, and advance by each set's
   `advance`, plus spacing and kerning.

**Caches and digests.** A cache carries `sourceDigest`: a SHA-256 of the
owner's JSON in RFC 8785 canonical form ([§4.8](./spec/SPEC.md#48-digests)). A
reader that can compute digests should check them, and treat a mismatch as
stale: regenerate the stitches if it can, otherwise warn before sewing them
([§5.4](./spec/SPEC.md#54-caches)). A reader that cannot compute digests
can't tell a stale cache from a current one, so it should say it is sewing
caches it has not checked. An editor (level 4) must check digests, and must
drop or regenerate a cache when it changes the object.

## Writing a machine file as `.oed`

A design converted from a machine file has no objects to regenerate from
([§8.4](./spec/SPEC.md#84-stitch-only-designs)). Write:

- `mimetype`, first and **stored** (not deflated), with no extra field;
- `manifest.json`, with a `parts` entry for every ZIP entry except
  `mimetype`, `manifest.json` itself and directory entries;
- `metadata.json`, with at least a `title`, and a `license` when you know it;
- `design.json`: `unitsPerMm` matching the source (10 for 0.1 mm), one
  `threads` entry per colour, and one `stitches` object per colour block,
  in order, each with its block's `thread`:

```json
{
  "unitsPerMm": 10,
  "threads": [{ "id": "t1", "color": "#1F3A93", "name": "Navy" }],
  "objects": [
    { "id": "b1", "type": "stitches", "thread": "t1",
      "stitches": { "ops": [
        { "op": "jump", "xy": [0, 0] },
        { "op": "stitch", "xy": [0, 0, 25, 0, 50, 4] },
        { "op": "trim" } ] } }
  ]
}
```

Packing (§5.5) is optional for a writer, but every reader must accept it.
Write coordinates exactly as the machine file stores them, and keep a
machine stop with a reason as a `stop` op.

## Example: a Python reader

[`examples/python/oef_read.py`](./examples/python/oef_read.py) is a complete
level 1 reader that uses the standard library only. It identifies the file,
checks the manifest and the ZIP's sizes, expands packed programs, and sews
a design from its stored stitches. It does not compute digests, so it
sews caches without checking them and warns that it has:

```bash
python3 oef_read.py design.oed               # a summary: threads, objects, stitch count
python3 oef_read.py --csv design.oed > p.csv # every needle position in mm, with its colour
python3 oef_read.py --ops design.oed         # the joined stitch program, as JSON
python3 oef_read.py font.oef                 # glyphs and stitch sizes
```

Its functions (`sniff`, `open_package`, `decode_packed`, `design_ops`,
`needle_points`) map one to one onto the steps above. Copy them into your
own code. The reference implementation's tests check its output against the
TypeScript reader.

## Reference implementations

| Language | Where | Covers |
|---|---|---|
| TypeScript / JavaScript | [`src/`](./src) (`@threadready/oef`, not on npm yet), zero dependencies, browsers and Node 18+ | read, write, validate (levels 1, 2 and 4; no stitch generator) |
| Rust | [`rust/`](./rust/README.md) (crate `oef-codec`, not on crates.io yet), `no_std` | read, write, validate, as the TypeScript |
| Python | [`examples/python/oef_read.py`](./examples/python/oef_read.py) | level 1 reading |

## Checking your files

- **JSON Schemas** (draft 2020-12) for every JSON part are in
  [`schemas/`](./schemas). They check structure only.
- **The validator** in the reference implementation checks every MUST in the
  spec, and reports errors and warnings with JSON Pointers:
  `validatePackage(readOefPackage(bytes))`.
- **Examples**: [`examples/design/`](./examples/design) has a design that
  uses every object type, and [`examples/font/`](./examples/font) has a small
  hybrid font.
- **Interoperability**: write a file, read it back with the reference
  implementation, and compare.

## Extensions

Data the core format has no member for lives under a namespaced
`extensions` member ([§7](./spec/SPEC.md#7-extensions)). A reader ignores
namespaces it doesn't know. An editor keeps them, and drops data bound to an
object it changed. The registered namespaces are listed in
[Appendix B](./spec/SPEC.md#appendix-b-extension-registry), with a document
for each under [`spec/extensions/`](./spec/extensions).

## Questions and changes

Open an issue at
<https://github.com/LambdaCoffieLLC/open-embroidery-format>. Comments on
the draft, implementation reports and requests for extension namespaces are
all welcome. The open questions for 0.1 are listed in
[Appendix D](./spec/SPEC.md#appendix-d-open-questions-for-01).
