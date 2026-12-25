# Open Embroidery Format (OEF) 0.1

**Status: working draft, 2026-11-04.** Anything here may change before 1.0, and 0.x
versions make no compatibility promise. Comments and implementation reports are
welcome.

**Editors:** ThreadReady (LambdaCoffie LLC).

**Licence:** this specification is licensed under
[Creative Commons Attribution 4.0 International](./LICENSE) (CC BY 4.0). The JSON
schemas and the reference implementation in this package are licensed under the
[Apache License 2.0](../LICENSE). Anyone may implement OEF, in any software, open or
closed, without payment or permission.

---

## Contents

1. [Introduction](#1-introduction)
2. [Package](#2-package)
3. [Metadata](#3-metadata)
4. [Common data types](#4-common-data-types)
5. [Stitch programs](#5-stitch-programs)
6. [Objects](#6-objects)
7. [Extensions](#7-extensions)
8. [Design files (`.oed`)](#8-design-files-oed)
9. [Font files (`.oef`)](#9-font-files-oef)
10. [Conformance](#10-conformance)
11. [Converters and source files](#11-converters-and-source-files)
12. [Security considerations](#12-security-considerations)
13. [Media types and identification](#13-media-types-and-identification)

Appendices: [A. Suggested defaults](#appendix-a-suggested-defaults) ·
[B. Extension registry](#appendix-b-extension-registry) ·
[C. Mapping from existing formats](#appendix-c-mapping-from-existing-formats) ·
[D. Open questions](#appendix-d-open-questions-for-01)

---

## 1. Introduction

Embroidery software today saves work in two kinds of file:

- **Machine files** (DST, PES, JEF, EXP and many more) hold needle penetrations
  and commands. Every machine can sew them, but they cannot be edited the way
  they were designed: a satin column is just thousands of points.
- **Working files and fonts** (each editor's own design format, and each
  lettering program's own font format) hold the objects a design is made of.
  They are closed, often undocumented, and sometimes encrypted, so a design or
  an alphabet is locked to the program that made it.

OEF is an open format for both. It has two file types that share one container
and one object model:

- a **design file** (`.oed`): a design made of embroidery objects (runs, satin
  columns, fills, appliqué, lettering), with the stitches generated from them
  optionally cached alongside;
- a **font file** (`.oef`): an embroidery alphabet whose glyphs are objects,
  stitches, or both, at one or more sizes.

### 1.1 Design goals

1. **Open and simple to implement.** A ZIP of JSON documents. Any language can
   read one with its standard library. No part is encrypted or obfuscated.
2. **Objects are the source of truth; stitches can be cached.** An editor works
   with the objects. A viewer, or a program with no stitch engine, uses the
   cached stitches. A cache records what it was generated from, so a reader can
   tell whether it is still current.
3. **Lossless enough to be a working format.** Explicit units, explicit sew
   order, every parameter that changes the stitches, and extension data that
   programs preserve even when they do not understand it.
4. **Fonts are first-class.** A font can be scalable objects, pre-digitized
   stitch sets at fixed sizes (the way most commercial embroidery alphabets are
   sold), or both.
5. **Forward compatible.** A reader skips what it does not know and keeps it
   on a rewrite. A new object type still sews in an old reader, through its
   cached stitches.

### 1.2 Non-goals for 0.1

- Machine control beyond what machine files carry (speed tables, frame
  definitions, per-machine needle maps).
- A binary encoding of stitch data. JSON compresses well inside the ZIP. A
  packed encoding may be added later if real files show a need.
- Rights management. OEF carries licence terms as data and enforces nothing
  ([§2.6](#26-no-encryption-or-obfuscation)).

### 1.3 Notation

The key words MUST, MUST NOT, REQUIRED, SHOULD, SHOULD NOT, RECOMMENDED, MAY and
OPTIONAL are to be interpreted as described in RFC 2119 and RFC 8174 when, and
only when, they appear in all capitals.

JSON members are written `like.this`. "Absent" means the member does not appear.
Unless a section says otherwise, an absent optional member and a member set to
`null` mean the same thing, and writers SHOULD omit the member rather than write
`null`.

`schemas/` holds a JSON Schema (draft 2020-12) for every JSON part. The schemas
check structure; this document is normative where the two differ.

---

## 2. Package

### 2.1 Container

An OEF file is a ZIP archive as defined by PKWARE's APPNOTE.TXT, with these
restrictions:

- Each entry MUST be stored (method 0) or deflated (method 8).
- Entries MUST NOT be encrypted: bit 0 of the general purpose flag MUST be 0,
  and there MUST NOT be a central directory encryption header or strong
  encryption records.
- The archive MUST NOT span multiple files and MUST NOT need ZIP64: a 0.1 file
  is under 4 GiB and has at most 65,534 entries.
- Entry names MUST be UTF-8 and SHOULD set general purpose bit 11. They use `/`
  as the separator, MUST NOT start with `/`, MUST NOT contain a `.` or `..`
  segment, a backslash or a NUL, and MUST be unique. Names are case-sensitive.
- Directory entries (names ending in `/`) MAY appear and are ignored.

Readers MUST locate entries through the central directory and MUST use its
sizes, so data descriptors (bit 3) are allowed. Writers SHOULD NOT use them.

### 2.2 The `mimetype` entry

The first entry in the archive MUST be named `mimetype`, MUST be stored
uncompressed, MUST have no extra field, and MUST contain exactly the package's
media type in ASCII with no trailing newline:

| Package | `mimetype` content |
|---|---|
| Design | `application/vnd.oef.design+zip` |
| Font | `application/vnd.oef.font+zip` |

Because of this rule the bytes at offset 30 are `mimetype` and the media type
starts at offset 38, so a program can identify an OEF file from its first 70
bytes without unzipping it (the same technique EPUB and OpenDocument use).

### 2.3 Parts

| Path | Required | Content |
|---|---|---|
| `mimetype` | yes | [§2.2](#22-the-mimetype-entry) |
| `manifest.json` | yes | [§2.4](#24-manifestjson) |
| `metadata.json` | yes | [§3](#3-metadata) |
| `design.json` | design packages | [§8](#8-design-files-oed) |
| `font.json` | font packages | [§9](#9-font-files-oef) |
| `thumbnail.png` | no | a preview image, PNG, RECOMMENDED 512 px on the long side |
| `previews/…` | no | further preview images (PNG or SVG) |
| `assets/…` | no | binary assets referenced from the document, e.g. a backdrop image |
| `stitches.bin` | no | packed stitch programs ([§5.5](#55-packed-programs)) |
| `extensions/<namespace>/…` | no | extension data ([§7](#7-extensions)) |

A writer SHOULD include `thumbnail.png`, so file browsers and libraries can show
a package without sewing it. It shows what the package sews: a design's
stitches; for a font, a short sample set in it (for example "Aa Bb Cc", or
"ABC" when the font has only capitals). The background SHOULD be transparent.
A thumbnail is not bound to the content: an editor that changes what the
package sews SHOULD regenerate it or remove it.

All JSON parts MUST be UTF-8 without a byte order mark, and MUST be valid JSON
(RFC 8259). Numbers MUST be finite.

Readers MUST ignore entries they do not recognise. Editors MUST keep them on a
rewrite ([§10.2](#102-editor)).

### 2.4 `manifest.json`

```json
{
  "oef": "0.1",
  "type": "font",
  "document": "font.json",
  "generator": { "name": "ThreadReady Engine", "version": "0.2.0" },
  "created": "2026-11-04T18:30:00Z",
  "modified": "2026-11-04T18:30:00Z",
  "parts": [
    { "path": "metadata.json", "mediaType": "application/json", "role": "metadata" },
    { "path": "font.json", "mediaType": "application/json", "role": "document" },
    { "path": "stitches.bin", "mediaType": "application/octet-stream", "role": "stitches" }
  ],
  "extensionsUsed": [],
  "extensionsRequired": []
}
```

| Member | Type | Required | Meaning |
|---|---|---|---|
| `oef` | string | yes | format version, `"<major>.<minor>"` ([§2.5](#25-versioning)) |
| `type` | `"design"` \| `"font"` | yes | MUST agree with `mimetype` |
| `document` | string | yes | `design.json` or `font.json` |
| `generator` | object | yes | `name` (required), `version`, `url` of the program that wrote the file |
| `created`, `modified` | string | no | RFC 3339 date-times |
| `parts` | array | yes | one entry per archive entry other than `mimetype`, `manifest.json` and directory entries |
| `extensionsUsed` | string[] | no | every extension namespace that appears in the package |
| `extensionsRequired` | string[] | no | namespaces a reader must understand to sew the file as intended |

A part entry has `path`, `mediaType`, `role` (`document`, `metadata`,
`thumbnail`, `preview`, `asset`, `stitches`, `geometry` (packed point lists of
`font.lettering`'s drawings, [§9.9](#99-lettering-converted-from-a-source-model)) or `extension`) and, for extension parts,
`namespace`. Readers keep parts whose role they do not know, as they keep
unknown parts.

A reader that does not understand a namespace in `extensionsRequired` MUST NOT
present its own stitch generation for the package as faithful. It MAY still
display or sew cached stitches. Writers SHOULD keep `extensionsRequired` empty:
an OEF file should sew correctly in any conforming reader.

### 2.5 Versioning

`oef` is `"<major>.<minor>"`. A reader:

- MUST refuse a package whose major version it does not implement;
- SHOULD read a package with a higher minor version, ignoring members and
  object types it does not know, and SHOULD tell the user the file is newer;
- in the 0.x series MAY refuse any version other than the ones it implements,
  because 0.x minors may break compatibility.

From 1.0, a minor version only adds optional members, object types, stitch ops
and enum values; anything else needs a new major version.

### 2.6 No encryption or obfuscation

An OEF package, and every part in it, MUST NOT be encrypted, obfuscated,
scrambled, or otherwise transformed so that the content cannot be read with
this specification alone. Compression with DEFLATE inside the ZIP is the only
permitted transformation.

Licence terms, copyright and permissions are carried as data in
[`metadata.json`](#3-metadata). They inform users and policy. They are not
technical protection measures, and OEF has none.

*Rationale (informative): an open format is only open if anyone can read it.
Keeping protection out of the format also means no OEF reader or converter ever
needs to circumvent anything.*

---

## 3. Metadata

`metadata.json` describes the work. Every member is optional; an empty object is
valid.

```json
{
  "title": "Sweet Script Swirl",
  "description": "Script alphabet with swirl capitals.",
  "keywords": ["script", "monogram"],
  "language": "en",
  "authors": [{ "name": "Example Designs", "role": "digitizer", "url": "https://example.com" }],
  "copyright": "© 2025 Example Designs",
  "license": { "name": "Example Designs Font Licence", "url": "https://example.com/licence" },
  "permissions": { "commercialUse": true, "redistribution": false, "conversion": null },
  "provenance": [
    {
      "action": "imported",
      "date": "2026-11-04T18:30:00Z",
      "tool": { "name": "ThreadReady Engine", "version": "0.2.0" },
      "from": { "format": "dst", "name": "Sweet Script Swirl (78 files)", "size": 1234567 }
    }
  ],
  "source": { "url": "https://example.com/fonts/sweet-script", "sku": "ED-1042" }
}
```

| Member | Type | Meaning |
|---|---|---|
| `title`, `description` | string | |
| `keywords` | string[] | |
| `language` | string | BCP 47 tag of the title and description |
| `authors` | array | `name` (required), `role` (`designer`, `digitizer`, `publisher`, `contributor`, or other text), `url`, `email` |
| `copyright` | string | copyright notice |
| `license` | object | `spdx` (an SPDX id or expression); for a licence with no SPDX id, any of `name`, `url` and `text` |
| `permissions` | object | advisory booleans `commercialUse`, `modification`, `conversion`, `redistribution` (`null` = unknown), and `notes` |
| `provenance` | array | history, oldest first ([§3.1](#31-provenance)) |
| `source` | object | where the work is published or sold: `url`, `sku`, `name` |

### 3.1 Provenance

Each provenance entry has an `action` (`created`, `imported`, `converted`,
`edited`, or other text), and optionally `date`, `tool` (`name`, `version`,
`url`), `from` and `notes`. `from` describes a source file: `format` (its
lower-case extension, e.g. `bx`, `pes`), `name`, `size` in bytes, and `sha256`
(64 lowercase hex digits).

A converter MUST add an `imported` or `converted` entry naming the source format
([§11](#11-converters-and-source-files)). It MUST copy the source's licence,
copyright and author information into the matching members when the source
carries them, and MUST NOT write licence or permission values that the source
does not state. Converting a file does not change who owns it or what its
licence allows.

---

## 4. Common data types

### 4.1 Units

`design.json` and `font.json` each have a REQUIRED `unitsPerMm` member, a
positive number. Every length in the document (coordinates, widths, spacings,
stitch lengths, insets and compensation amounts) is in document units:

```text
millimetres = value / unitsPerMm
```

Common values are `10` (0.1 mm, the resolution of most machine formats), `1`
and `100`. A converter SHOULD choose the unit its source uses, so that values
convert without rounding.

### 4.2 Coordinates and angles

- x grows to the right and **y grows down**, as in SVG and on screen.
- Angles are in **degrees, measured from +x towards +y**. On screen, with y
  down, positive angles turn clockwise. A converter from a y-up source negates
  its angles.
- A direction angle (fill rows, satin direction) is taken modulo 180; any other
  angle modulo 360.
- In a design, (0, 0) SHOULD be the intended centre of sewing: the hoop centre
  when a hoop is given.
- In a font, each glyph has its own origin, on the baseline at the left edge of
  the glyph's advance box ([§9.4](#94-glyphs)). Because y grows down, the parts
  of a glyph above the baseline have negative y.

### 4.3 Transforms

A transform is `[a, b, c, d, e, f]`, the matrix

```text
| a c e |
| b d f |
| 0 0 1 |
```

mapping `(x, y)` to `(a·x + c·y + e, b·x + d·y + f)`, as in SVG.

An object's `transform` maps its local coordinates (its geometry, `entry`,
`exit`, `rungs`, and direction angles) to its parent's: the parent group, or
the document. Lengths that describe stitching (`spacing`, `stitchLength`,
`inset`, underlay and appliqué widths, compensation amounts, tie lengths) are
physical and are **not** scaled by a transform. Lengths that describe the shape
are geometry and **are** scaled, by the square root of the absolute
determinant: a centerline satin's `width`, and a motif's `width`, `height` and
`gap`. Font sizing ([§9.2](#92-metrics)) follows the same split. Cached stitches
are always in document coordinates, after every transform.

Transforms SHOULD be non-degenerate (non-zero determinant). Writers MAY bake a
transform into the geometry instead.

### 4.4 Path data

A path is a string in a strict subset of SVG path syntax:

| Command | Arguments | Meaning |
|---|---|---|
| `M` | `x y` | start a subpath at (x, y) |
| `L` | `x y` | straight line to (x, y) |
| `C` | `x1 y1 x2 y2 x y` | cubic Bézier to (x, y) with control points (x1, y1), (x2, y2) |
| `Q` | `x1 y1 x y` | quadratic Bézier to (x, y) |
| `Z` | | close the subpath back to its start |

Rules:

- Coordinates are absolute. Lower-case (relative) commands, `H`, `V`, `S`, `T`
  and `A` are not part of the subset.
- Every segment starts with its command letter (no implicit repetition).
- Tokens are separated by one or more U+0020 SPACE or comma characters, and a
  path MAY begin or end with spaces. Numbers use JSON number syntax: an
  optional `-`, no `+`, an optional exponent.
- A path is one or more subpaths, each starting with `M`. After `Z`, the next
  command, if any, MUST be `M`.

Example: `"M 0 0 L 100 0 C 120 0 140 20 140 40 L 0 40 Z"`.

Writers MUST write the subset. Readers MUST accept it and MAY accept any SVG
path data.

A **closed subpath** ends in `Z`. Fill shapes ([§6.5](#65-fill)) use closed
subpaths; a writer SHOULD NOT rely on a reader closing an open one.

### 4.5 Identifiers

`id` values are strings of 1 to 128 Unicode code points with no control
characters (general category Cc). They are case-sensitive and MUST be unique
within their scope. Scopes are separate from each other:

- thread ids, within a document's `threads` (a font's colour layers);
- object ids, within a design, recursively through groups, or within one
  glyph's `objects`, recursively;
- glyph ids, within a font;
- stitch size ids, within a font.

### 4.6 Threads

```json
{ "id": "t1", "color": "#1F3A93", "name": "Navy", "brand": "Isacord", "line": "40",
  "code": "3554", "weight": 40, "material": "polyester", "needle": 3 }
```

| Member | Type | Required | Meaning |
|---|---|---|---|
| `id` | string | yes | |
| `color` | string | yes | sRGB, `#RRGGBB`, upper or lower case |
| `name` | string | no | colour name |
| `brand` | string | no | manufacturer |
| `line` | string | no | product line |
| `code` | string | no | catalogue number |
| `weight` | number | no | thread weight, e.g. `40` |
| `material` | string | no | `polyester`, `rayon`, `cotton`, `metallic`, `silk`, `wool`, or other text |
| `needle` | integer | no | needle to load it on (1-based), for multi-needle machines |

### 4.7 Points and boxes

A point is `[x, y]`. A box is `[minX, minY, maxX, maxY]`, all in document units.

### 4.8 Digests

A digest identifies JSON content so that cached stitches and bound extension
data can be checked against what they were made from. It is the string
`sha256:` followed by the 64 lowercase hex digits of the SHA-256 hash (FIPS
180-4) of the UTF-8 bytes of the content's JSON Canonicalization Scheme form
(JCS, RFC 8785).

The **digest form** of an object is the object with the members `extensions`,
`name` and `locked` removed, and `stitches` removed too unless the object's
`type` is `stitches` (whose program is its content, [§6.8](#68-stitches)). The
same is done to every object in its `children`, recursively. The removed members
do not change how an object sews. (`hidden` stays: hiding an object changes what
a group or design sews.)

Because an absent member and one set to `null` mean the same thing
([§1.3](#13-notation)), every object member whose value is `null` is removed,
at every depth, before a digest is computed. Array elements are kept as they are.

| Digest | Computed over |
|---|---|
| object digest | the object's digest form |
| glyph digest | `{"objects": [...], "advance": …, "stitches": [...]}`: the digest forms of the glyph's `objects` in order, its `advance`, and its stitch sets in order with each set's `extensions` member removed (an absent `advance` is left out; absent lists are empty arrays) |
| design digest | `{"objects": [...], "machine": …, "unitsPerMm": …, "defaults": …}`: the digest forms of the design's `objects`, and its `machine`, `unitsPerMm` and `defaults` members (absent ones left out) |

An object's stitches also depend on things outside its digest form: the
document's `unitsPerMm` and `defaults`, and the transforms of the groups around
it. That is why caches live only on top-level objects
([§5.4](#54-caches)), and why an editor that changes `unitsPerMm` or `defaults`
MUST treat every cache in the document as stale. The design digest covers both,
so a design cache is checked against them; an object cache is not, so a reader
cannot detect such a change made by an editor that ignores this rule.

---

## 5. Stitch programs

A stitch program is a list of machine operations in sewing order. It is how OEF
stores every stitch: object caches, whole-design caches, `stitches` objects and
stitch glyphs.

```json
{
  "generator": { "name": "ThreadReady Engine", "version": "0.2.0" },
  "sourceDigest": "sha256:9f2c…",
  "ops": [
    { "op": "color", "thread": "t1" },
    { "op": "jump", "xy": [-120, -40] },
    { "op": "stitch", "xy": [-120, -40, -95, -40, -70, -41, -45, -40] },
    { "op": "trim" },
    { "op": "color", "thread": "t2" },
    { "op": "jump", "xy": [10, 5] },
    { "op": "stitch", "xy": [10, 5, 30, 5] }
  ]
}
```

| Member | Type | Required | Meaning |
|---|---|---|---|
| `ops` | array | yes | the operations |
| `generator` | object | no | `name`, `version` of the stitch generator |
| `sourceDigest` | string | no | digest of the owner it was generated from ([§5.4](#54-caches)) |

### 5.1 Operations

| `op` | Members | Meaning |
|---|---|---|
| `color` | `thread` | change to this thread. In a font, `thread` is a colour layer id ([§9.3](#93-colour-layers)) |
| `stitch` | `xy`, `applique`? | penetrate the fabric at each point in turn |
| `jump` | `xy` | move the frame to each point in turn with the needle up |
| `trim` | | cut the threads at the current position |
| `stop` | `reason`?, `message`? | pause the machine for the operator |
| `sequin` | `xy`, `size`? | penetrate and drop a sequin at each point |

`xy` is a flat array `[x0, y0, x1, y1, …]` with an even number of entries, at
least two.

`stitch.applique` says what an appliqué run does: `placement` (the line that
shows where the fabric goes), `tackdown` (the line that holds it down) or
`cover` (what sews over its cut edge). Absent, the run is ordinary thread. It
lets a reader that sews only the stitches (a stitch-only design, [§8.4](#84-stitch-only-designs))
still tell an operator where the machine stops for the fabric: the colour
change or `stop` after a `placement` run is where the fabric goes down, and
after a `tackdown` run where it is trimmed. A reader that does not know a
value treats the run as ordinary thread. Writers SHOULD start a new `stitch`
op where the role changes.

`stop.reason` is one of `applique-placement` (place the fabric),
`applique-trim` (trim the fabric), `foam` (place or remove foam), `operator`, or
other text. `message` is text to show the operator.

Readers MUST ignore an op they do not know and SHOULD warn that the stitches may
not sew as intended. Editors MUST keep unknown ops.

### 5.2 Semantics

- The needle has a current position. Before the first op it is undefined: the
  first point of the first `stitch`, `jump` or `sequin` op is where sewing
  starts.
- A stitch is a straight thread from the previous penetration to the next.
  Each point of a `stitch` op is one penetration; the thread runs from the
  current position to it, so the first point of a `stitch` op after a `jump`
  normally repeats the jump's last point (a zero-length stitch that anchors the
  thread), or is one stitch length from it.
- A jump moves without penetrating. A jump does not imply a trim; a reader or
  encoder MAY add trims to jumps longer than the document's
  `machine.trimJumpLength`.
- A program SHOULD start with a `color` op. When it does not, the thread is
  the owner's: the object's `thread`, or for a glyph the font's first colour
  layer. A design-level program has no owner thread, so it MUST start with a
  `color` op (after any leading `jump` ops).
- A `color` op to the current thread is a no-op.
- Programs are logical, not encoded for a machine: a stitch MAY be longer than a
  particular machine allows, and a converter to a machine format splits long
  stitches and jumps as that format needs. Writers SHOULD NOT write stitches
  longer than `machine.maxStitchLength` when the document sets it.
- There is no end op; the program ends after its last op.

### 5.3 Precision

Writers SHOULD round stitch coordinates to 0.01 mm or coarser. Coordinates
taken from a machine file SHOULD be written exactly as the file stores them
(choose `unitsPerMm` accordingly, [§4.1](#41-units)).

### 5.4 Caches

A stitch program stored on an object, on a design, or on a glyph's object
layer is a **cache**: it was generated from the owner and can be generated
again. A cache SHOULD carry `sourceDigest`, the owner's digest
([§4.8](#48-digests)) at the time it was generated.

Caches MAY appear on a design's top-level objects (a top-level group's cache
covers all its children), on a glyph's top-level objects, and on the design.
Objects nested inside a group MUST NOT carry caches, because their document
coordinates depend on the group's transform, which their digest does not
cover. Readers ignore caches on nested objects.

- A reader that can compute digests SHOULD check them. When a digest does not
  match, the cache is **stale**: the reader SHOULD regenerate the stitches if it
  can, and otherwise SHOULD warn before sewing them.
- A cache without `sourceDigest` MAY be used, but is stale as soon as the owner
  is edited.
- An editor that changes an object's digest form MUST remove or regenerate that
  object's cache and every cache containing it (the design cache, a group's
  cache). One that changes `unitsPerMm` or `defaults` MUST do so for every
  cache.
- An object of an unknown type can only be sewn from its cache. A reader sews
  it from its cache, warning when the cache is stale or undigested, and skips it
  with a warning when it has none.

The stitch program of a `stitches` object ([§6.8](#68-stitches)) and of a stitch
glyph ([§9.5](#95-stitch-glyphs)) is not a cache: it is the source of truth and
has no `sourceDigest`.

---

### 5.5 Packed programs

Stitch data is most of a font or a large design. Written as JSON numbers it is
several times larger than it needs to be, so a program MAY be stored **packed**:
its ops as a compact byte stream in a binary part, with only a reference left in
the JSON.

```json
{ "generator": { "name": "ThreadReady Engine" }, "sourceDigest": "sha256:…",
  "packed": { "part": "stitches.bin", "offset": 18342, "length": 2210 } }
```

A packed program has `packed` instead of `ops`; every other member stays in the
JSON. `packed.part` names a part with `"role": "stitches"` (media type
`application/octet-stream`); `offset` and `length` are the byte range of this
program in it. Writers SHOULD put all of a package's packed programs in one part
named `stitches.bin`, one after another, so that the ZIP's DEFLATE compresses them
together.

The byte stream is a sequence of records, each a tag byte and its payload:

| Tag | Op | Payload |
|---|---|---|
| `0x01` | `stitch` | `n`, then `n` points |
| `0x02` | `jump` | `n`, then `n` points |
| `0x03` | `sequin` | `n`, then `n` points |
| `0x04` | `trim` | none |
| `0x05` | `stop` | none |
| `0x06` | `color` | `t`: the index of the thread in the document's `threads` (a font's colour layers), 0-based |

- `n` and `t` are unsigned LEB128 varints: seven bits per byte, least significant
  group first, the high bit set on every byte but the last. A varint MUST be at
  most 5 bytes long and its value MUST fit in 32 bits. `n` is at least 1.
- A point is two signed varints, `dx` then `dy`: the difference from the previous
  point of the program (the last point of any `stitch`, `jump` or `sequin` record
  before it), or from (0, 0) for the program's first point. A signed value `v` is
  written as the unsigned varint of its zigzag form, `(v << 1) ^ (v >> 31)`
  (0, -1, 1, -2, … become 0, 1, 2, 3, …), so each difference MUST be a signed
  32-bit integer.
- Points are integers in document units. A program whose coordinates are not all
  integers cannot be packed; choose `unitsPerMm` so they are ([§4.1](#41-units)).
- A program with a `stop` that has a `reason` or `message`, a `sequin` with a
  `size`, a `color` naming a thread not in `threads`, an op with any other
  member the records do not hold (an unknown one, kept by an editor), or an op
  this version does not define cannot be packed either, and stays inline.
- The record stream MUST end exactly at `offset + length`.

A reader MUST accept packed and inline programs alike, and MUST treat a packed
program exactly as the inline program it expands to: digests
([§4.8](#48-digests)), caches and every other rule apply to the expanded `ops`.
Writers SHOULD pack every program they can that has more than a few points.

*Informative: on four commercial fonts, packing cut the compressed font
document by 3 to 5 times against absolute coordinates in JSON (Roboto Extra
Bold 592 KB to about 194 KB, a 69-glyph × 5-size script font 1,614 KB to 299
KB). Delta coding with variable-length integers, then a general-purpose entropy
coder, is the simple end of current practice for integer sequences (Lemire et
al., Stream VByte, arXiv:1709.08990; Loncaric et al., Pcodec,
arXiv:2502.06112).*

## 6. Objects

Designs and object glyphs are made of objects. An object is a JSON object with
a `type`. The order of objects in a list is the order they are sewn in.

### 6.1 Members common to every object

| Member | Type | Meaning |
|---|---|---|
| `id` | string | REQUIRED, unique in its scope ([§4.5](#45-identifiers)) |
| `type` | string | REQUIRED: `run`, `satin`, `fill`, `applique`, `lettering`, `stitches`, `group`, or a future type |
| `name` | string | label for the user |
| `thread` | string | thread id (a colour layer id in a font). REQUIRED for `run`, `satin`, `fill` and `applique` |
| `hidden` | boolean | not shown or sewn (default false) |
| `locked` | boolean | not editable in an editor (default false) |
| `transform` | transform | [§4.3](#43-transforms) |
| `entry`, `exit` | point | where sewing should start and end, when the object cares |
| `tieIn`, `tieOut` | tie | locking stitches at the start and end ([§6.2.3](#623-ties)) |
| `trimAfter` | boolean | trim after this object even when the next one is close |
| `stopBefore` | boolean | machine stop before this object |
| `underlay` | underlay[] | passes sewn before the top stitching, in order ([§6.2.1](#621-underlay)) |
| `compensation` | compensation | pull compensation ([§6.2.2](#622-pull-compensation)) |
| `params` | object | type-specific stitch parameters |
| `stitches` | stitch program | cached stitches ([§5.4](#54-caches)) |
| `extensions` | object | extension data ([§7](#7-extensions)) |

A parameter that is absent takes its value from the document's `defaults`
([§6.9](#69-defaults)), then from the reader's own defaults. Appendix A lists
suggested values. Because two programs' defaults differ, a writer that wants an
object to sew the same everywhere SHOULD write every parameter that matters.

A reader that meets an unknown `type` MUST NOT fail. It SHOULD sew the object's
cached stitches when present, and otherwise skip the object and warn. Editors
MUST keep unknown objects, in place, with all their members.

### 6.2 Shared parameter types

#### 6.2.1 Underlay

```json
{ "type": "edge", "inset": 4, "stitchLength": 20 }
```

| Member | Meaning |
|---|---|
| `type` | `center` (a run down the middle of a column), `edge` (a run inset from the edge), `zigzag` (a light satin), `tatami` (open fill rows) |
| `inset` | distance in from the edge |
| `spacing` | `tatami`: distance between rows. `zigzag`: distance between successive points on the same edge |
| `stitchLength` | |
| `angle` | tatami rows, in the object's local frame |

#### 6.2.2 Pull compensation

Thread pulls fabric in along the stitch direction, so columns and fills are
widened to compensate.

```json
{ "absolute": 2, "percent": 10 }
```

At the top level, `absolute` is a length added to **each** side, and `percent`
is a percentage of the column width added **in total**, half to each side.
`left` and `right` (`{ "absolute"?, "percent"? }`) replace both values for one
side, and are per side: `left.absolute` is added to the left side, and
`left.percent` is a percentage of the column width added to the left side.
Left and right are as seen travelling along a satin column's rails, or along a
fill row in the direction it is first sewn.

Example: a 4 mm column with `{ "absolute": 0.1, "percent": 10 }` grows by
0.1 + 0.2 mm on each side, 4.6 mm in all; with `{ "left": { "percent": 10 } }`
it grows by 0.4 mm on the left only.

#### 6.2.3 Ties

```json
{ "type": "lock", "length": 5, "count": 3 }
```

`type` is `none`, `lock` (small stitches that knot the thread) or `backtack`
(stitches back and forth along the path). `length` is the length of each tie
stitch, and `count` the number of penetrations the tie makes (a back-and-forth
A–B–A is 3).

### 6.3 Run

A line of stitches along a path.

```json
{ "id": "o1", "type": "run", "thread": "t1",
  "path": "M 0 0 L 300 0",
  "params": { "style": "running", "stitchLength": 25, "repeats": 1 } }
```

| Member | Meaning |
|---|---|
| `path` | REQUIRED. Open or closed |
| `params.style` | `running` (stitches of `stitchLength` along the path), `bean` (each stitch sewn back and forth), `manual` (one penetration at each path vertex; curves are flattened), `motif` (a repeated motif along the path) |
| `params.stitchLength` | |
| `params.repeats` | odd integer. `running`: passes over the whole path, alternating direction (3 = triple run), default 1. `bean`: strokes per stitch, default 3 |
| `params.motif` | for `motif`: `path` (one repeat in its own frame, scaled to `width` × `height`), and the needle-up `gap` between repeats. These three are geometry ([§4.3](#43-transforms)) |

### 6.4 Satin

A column of stitches sewn from one edge to the other.

```json
{ "id": "o2", "type": "satin", "thread": "t1",
  "rails": ["M 0 0 L 0 300", "M 40 0 L 40 300"],
  "rungs": [[0, 0, 40, 0], [0, 300, 40, 300]],
  "params": { "spacing": 4, "split": { "maxLength": 70 } },
  "underlay": [{ "type": "center", "stitchLength": 25 }, { "type": "zigzag", "spacing": 20, "inset": 4 }],
  "compensation": { "absolute": 2 } }
```

Geometry is one of:

- **rails**: two open paths, both running from the start of the column to its
  end. Optional `rungs` are direction lines `[x1, y1, x2, y2]` from a point on
  rail 0 to a point on rail 1, in order along the column; between rungs the
  stitch angle varies smoothly. When rungs are given, the first and last are the
  column's ends (a slanted end rung cuts the rails there). Without rungs, the
  generator chooses the pairing (typically by equal fractions of each rail's
  length).
- **centerline** plus **width**: an open path and a constant column width.
  `width` is geometry: it scales with transforms and font size
  ([§4.3](#43-transforms)).

| Member | Meaning |
|---|---|
| `params.spacing` | distance between successive penetrations along a rail (the satin density) |
| `params.split` | `maxLength`: split stitches longer than this; `mode`: `staggered` (default) or `random` |
| `params.shortStitching` | shorten alternate stitches on the inside of tight curves (default true) |

### 6.5 Fill

An area covered with rows of stitches.

```json
{ "id": "o3", "type": "fill", "thread": "t2",
  "shape": "M 0 0 L 400 0 L 400 300 L 0 300 Z M 100 100 L 100 200 L 300 200 L 300 100 Z",
  "fillRule": "evenodd",
  "params": { "pattern": "tatami", "angle": 45, "spacing": 4, "stitchLength": 35, "rowOffset": 0.25 },
  "underlay": [{ "type": "edge", "inset": 5 }, { "type": "tatami", "angle": 135, "spacing": 20 }] }
```

| Member | Meaning |
|---|---|
| `shape` | REQUIRED. Closed subpaths: the outline and its holes |
| `fillRule` | `evenodd` (default) or `nonzero`, which subpaths are holes, as in SVG |
| `params.pattern` | `tatami` (default; parallel rows), `contour` (rows following the outline), `spiral`, `radial`, `stipple` (a meandering run), `motif` (repeated motif tiles) |
| `params.angle` | row direction ([§4.2](#42-coordinates-and-angles)), in the object's local frame |
| `params.spacing` | distance between rows |
| `params.stitchLength` | |
| `params.rowOffset` | how far each row's penetrations shift, as a fraction of `stitchLength` (0 to 1). Default 0.25 |
| `params.minStitchLength` | shortest stitch the generator may leave at a row's end |
| `params.gradient` | `from` and `to` row spacings, varying linearly across the shape in the direction `gradient.angle` (default: at right angles to the rows) |
| `params.motif` | for `motif`: the tile, as for runs |

### 6.6 Appliqué

A fabric piece sewn down in stages.

```json
{ "id": "o4", "type": "applique", "thread": "t3",
  "shape": "M 0 0 L 300 0 L 300 300 L 0 300 Z",
  "params": { "placement": { "stitchLength": 25 },
              "tackDown": { "style": "zigzag", "width": 15, "spacing": 15 },
              "cover": { "style": "satin", "width": 35, "spacing": 4 },
              "stops": "placement" } }
```

Sewing order: the **placement** line (a run on `shape`, showing where the fabric
goes); a stop (`applique-placement`); the **tack-down** (holding the fabric);
a stop (`applique-trim`, the operator trims the fabric); the **cover** (usually a
satin over the raw edge). Each stage MAY be `false` to leave it out. `stops` is
`placement` (default: the two stops above) or `none`.

| Member | Meaning |
|---|---|
| `params.placement.stitchLength` | the placement run's stitch length |
| `params.tackDown.style` | `running` (default), `zigzag` or `e-stitch` |
| `params.tackDown.width`, `.spacing` | for `zigzag` and `e-stitch`: the stitch's width, and the distance between successive points on the same edge |
| `params.tackDown.inset` | distance in from `shape` (default 0) |
| `params.cover.style` | `satin` (default), `e-stitch` or `bean` |
| `params.cover.width`, `.spacing` | the cover's width, centred on `shape`, and its satin spacing |
| `params.stops` | `placement` (default) or `none` |

### 6.7 Lettering

Text set in an OEF font.

```json
{ "id": "o5", "type": "lettering", "thread": "t1",
  "text": "Emma",
  "font": { "family": "Sweet Script", "style": "Swirl", "digest": "sha256:…" },
  "size": 250,
  "layout": { "kind": "arc", "radius": 600, "align": "center", "origin": [0, 0], "letterSpacing": 0.02 },
  "letters": [{ "index": 0, "thread": "t2" }],
  "stitches": { "sourceDigest": "sha256:…", "ops": [] } }
```

| Member | Meaning |
|---|---|
| `text` | REQUIRED. Lines are separated by `\n` |
| `font` | REQUIRED. `family` (required), `style`, `uri` (a URL, or a path to a font packaged under `assets/`), `digest` (the digest of the font file's bytes, SHA-256 as in [§4.8](#48-digests) but over the raw file) |
| `size` | REQUIRED. The letter height: the font's `metrics.referenceHeight` is set to this length ([§9.2](#92-metrics)) |
| `layout.kind` | `line` (default), `arc` or `path` |
| `layout.align` | `start` (default), `center` or `end`: which point of the baseline sits on `origin` |
| `layout.origin` | baseline anchor, default `[0, 0]` |
| `layout.angle` | baseline angle, for `line` |
| `layout.radius` | for `arc`; positive sets the text on the outside (top) of the circle, negative on the inside |
| `layout.path` | the baseline, for `path` |
| `layout.letterSpacing` | added to the font's letter spacing, as a fraction of `size` |
| `layout.wordSpacing`, `layout.lineSpacing` | replace the font's, as fractions of `size` |
| `layout.kerning` | apply the font's kerning (default true) |
| `letters` | per-letter overrides: `index` (in code points, counting `\n`), `offset` (point), `rotate`, `scale`, `thread` |
| `layerThreads` | font colour layer id → design thread id ([§9.3](#93-colour-layers)) |
| `defaults` | overrides for the font's default stitch parameters ([§6.9](#69-defaults)) |

A lettering object SHOULD carry cached stitches: a reader may not have the font.

### 6.8 Stitches

A block of stitches with no generating parameters, such as one colour of an
imported machine file. Its `stitches` member is REQUIRED and is the source of
truth ([§5.4](#54-caches)). The program is geometry: it is in the object's local
frame, and the object's `transform` applies to it.

```json
{ "id": "o6", "type": "stitches", "thread": "t1",
  "stitches": { "ops": [{ "op": "jump", "xy": [0, 0] }, { "op": "stitch", "xy": [0, 0, 25, 0, 50, 0] }] } }
```

### 6.9 Defaults

A design or font MAY carry `defaults`, the parameters an object uses when it does
not set them:

```json
{
  "run":   { "stitchLength": 25 },
  "satin": { "spacing": 4, "underlay": [{ "type": "center" }], "compensation": { "absolute": 2 } },
  "fill":  { "pattern": "tatami", "spacing": 4, "stitchLength": 35, "angle": 45 },
  "applique": { "stops": "placement" },
  "tieIn": { "type": "lock" },
  "tieOut": { "type": "lock" }
}
```

`defaults.satin` and `defaults.fill` take the members of the type's `params`
plus `underlay` and `compensation`. An object's own `underlay` replaces the
default list (it is not merged). For a lettering object the order is: the
object's `defaults`, then the font's `sizeOverrides` and `defaults`
([§9.7](#97-object-glyphs)), then the design's `defaults`.

### 6.10 Groups

```json
{ "id": "g1", "type": "group", "name": "Logo", "transform": [1, 0, 0, 1, 100, 0],
  "children": [ { "id": "o7", "type": "run", "thread": "t1", "path": "M 0 0 L 10 0" } ] }
```

`children` is REQUIRED and sewn in order. A group has no thread of its own. A
group MAY carry a cache covering all its children.

---

## 7. Extensions

Programs need to store things this specification does not define. They do so
in namespaced extensions, which every editor preserves.

### 7.1 Namespaces

A namespace MUST be lower-case ASCII letters, digits and hyphens in two or
more dot-separated segments, each starting with a letter, e.g. `example.notes`. The first segment identifies the organisation
or project that defines it. The `oef` first segment is reserved for extensions
published with this specification. Appendix B lists known namespaces.

### 7.2 Where extension data lives

- In any JSON object that this specification marks as extensible (the document
  root, objects, threads, glyphs, stitch programs, glyph stitch sets, metadata),
  as a member of `extensions`: `"extensions": { "<namespace>": <any JSON> }`.
- In parts under `extensions/<namespace>/`, listed in the manifest with
  `"role": "extension"` and the namespace.

Every namespace used SHOULD appear in the manifest's `extensionsUsed`.

### 7.3 Rules

- Extension data MUST NOT be required to sew the file as its generic content
  describes, unless the namespace is in `extensionsRequired`
  ([§2.4](#24-manifestjson)).
- Extension data MUST NOT change the meaning of a member this specification
  defines. It can refine or replace how *one program* generates stitches; a
  program that ignores it MUST still get a valid result from the generic
  content.
- Editors MUST preserve extension data and parts they do not understand, except
  as the next rule allows.
- **Bound data.** Extension data generated from the generic content (for
  example, a program's own richer description of a glyph) SHOULD carry
  `sourceDigest`, the owner's digest when it was written. A reader MUST NOT use
  bound data whose digest does not match the owner's current digest. An editor
  that changes the owner MAY drop the stale data.

---

## 8. Design files (`.oed`)

### 8.1 `design.json`

```json
{
  "unitsPerMm": 10,
  "hoop": { "name": "5x7", "width": 1300, "height": 1800, "shape": "rectangle" },
  "fabric": { "type": "knit" },
  "stabilizer": { "type": "cutaway" },
  "machine": { "maxStitchLength": 121, "trimJumpLength": 30 },
  "threads": [
    { "id": "t1", "color": "#1F3A93", "name": "Navy" },
    { "id": "t2", "color": "#FFFFFF", "name": "White" }
  ],
  "defaults": { "satin": { "spacing": 4 } },
  "objects": [ ],
  "stitches": { "sourceDigest": "sha256:…", "ops": [ ] }
}
```

| Member | Type | Required | Meaning |
|---|---|---|---|
| `unitsPerMm` | number | yes | [§4.1](#41-units) |
| `threads` | thread[] | yes | every thread the design uses (may be empty) |
| `objects` | object[] | yes | the design, in sew order (may be empty) |
| `hoop` | object | no | `width`, `height` (required), `id`, `name`, `shape` (`rectangle`, `oval`, `circle`, `other`), `rotation`. The hoop is centred on (0, 0) |
| `bounds` | box | no | advisory extent of the design |
| `fabric` | object | no | `type` (`woven`, `knit`, `terry`, `fleece`, `leather`, `cap`, `other`), `name`, `notes` |
| `stabilizer` | object | no | `type` (`cutaway`, `tearaway`, `washaway`, `heat-away`, `none`, `other`), `name` |
| `machine` | object | no | `maxStitchLength`, `minStitchLength`, `trimJumpLength`, `needles` |
| `defaults` | object | no | [§6.9](#69-defaults) |
| `stitches` | stitch program | no | the whole design as sent to a machine ([§8.3](#83-what-to-sew)) |
| `extensions` | object | no | [§7](#7-extensions) |

### 8.2 Threads and colour changes

Each sewable object names its thread. Sewing the objects in order, a colour
change happens wherever an object's thread differs from the previous object's.

### 8.3 What to sew

A program that sews or exports a design:

1. uses the design's `stitches` if it is present and current (its
   `sourceDigest` matches the design digest, [§4.8](#48-digests)); otherwise
2. walks the objects in order, skipping hidden ones, and for each object uses
   its current cache, or generates its stitches, or, for an unknown type, uses
   its cache as [§5.4](#54-caches) says; and joins them, adding a `color` op
   where the thread changes, jumps (with trims where `trimAfter` or
   `machine.trimJumpLength` says so) between objects, and a `stop` op for
   `stopBefore` after the travel, so the frame is at the object's start when the
   machine stops.
   A `stitches` object is joined as it is: its program says how it starts, so no
   jump or trim is added before it beyond a `color` op for a thread change.

A design cache MAY differ from the concatenation of object caches (it may
re-route travel between objects or add ties). It SHOULD NOT change what any
object sews.

### 8.4 Stitch-only designs

A design converted from a machine file has no objects to regenerate from. It
SHOULD hold one `stitches` object per colour block, in order, each with the
block's thread, so that the concatenation of [§8.3](#83-what-to-sew)
reproduces the machine file's sequence exactly. It MAY instead hold one
`stitches` object, or only a design-level `stitches` program.

---

## 9. Font files (`.oef`)

### 9.1 `font.json`

```json
{
  "unitsPerMm": 10,
  "family": "Sweet Script",
  "style": "Swirl",
  "version": "1.0",
  "kind": "stitch",
  "metrics": { "referenceHeight": 381, "capHeight": 381, "xHeight": 190, "ascender": 400, "descender": 150 },
  "sizes": { "min": 330, "max": 800, "recommended": 508 },
  "stitchSizes": [
    { "id": "1.5in", "height": 381, "label": "1.5 inch" },
    { "id": "2in", "height": 508, "label": "2 inch", "scaleRange": [0.85, 1.15] }
  ],
  "spacing": { "letter": 0.05, "word": 0.3, "line": 1.4 },
  "threads": [{ "id": "L1", "color": "#C2185B", "name": "Letter" }],
  "kerning": { "pairs": [["T", "o", -20]] },
  "joins": { "type": "none" },
  "fallbacks": { "case": false },
  "glyphs": [ ]
}
```

| Member | Type | Required | Meaning |
|---|---|---|---|
| `unitsPerMm` | number | yes | [§4.1](#41-units) |
| `family` | string | yes | font family name |
| `style` | string | no | style within the family, e.g. `Bold`, `Swirl` |
| `fullName` | string | no | |
| `version` | string | no | the font's own version |
| `kind` | string | yes | `object`, `stitch` or `hybrid`: which kinds of glyph the font holds. A font of kind `object` MUST NOT have stitch sets; one of kind `stitch` MUST NOT have glyph objects |
| `metrics` | object | yes | [§9.2](#92-metrics) |
| `sizes` | object | no | recommended letter heights `min`, `max`, `recommended` |
| `stitchSizes` | array | for `stitch` and `hybrid` | [§9.5](#95-stitch-glyphs) |
| `spacing` | object | no | `letter`, `word`, `line`, each a fraction of the size ([§9.6](#96-setting-text)) |
| `threads` | thread[] | yes | colour layers ([§9.3](#93-colour-layers)); at least one |
| `defaults` | object | no | default stitch parameters for object glyphs ([§6.9](#69-defaults)) |
| `sizeOverrides` | array | no | [§9.7](#97-object-glyphs) |
| `kerning` | object | no | `pairs`: `[leftGlyphId, rightGlyphId, value]`, value at `metrics.referenceHeight` |
| `joins` | object | no | script fonts: `type` `none` (default) or `run` (join each glyph's `exit` to the next glyph's `entry` with a run of `stitchLength`) or `touch` (the glyphs are drawn so that each meets the next: [§9.6](#96-setting-text)) |
| `fallbacks` | object | no | `case`: when a character has no glyph, use the glyph of its other case (default false) |
| `glyphs` | glyph[] | yes | [§9.4](#94-glyphs) |
| `extensions` | object | no | [§7](#7-extensions) |

### 9.2 Metrics

All metrics are positive distances from the baseline, at the font's own size:

| Member | Meaning |
|---|---|
| `referenceHeight` | REQUIRED. The height a lettering object's `size` sets. It SHOULD be the cap height; a font with no capitals uses its x-height or its tallest letter, and says so in `metadata.description`. Object glyph geometry is drawn at this height |
| `capHeight`, `xHeight` | |
| `ascender` | top of the tallest ascenders, above the baseline |
| `descender` | bottom of the deepest descenders, below the baseline |
| `lineGap` | extra space between lines |

To set text at size `S`, a renderer scales the font's geometry and metrics by
`k = S / referenceHeight`. Stitch parameters (spacing, stitch length, underlay
insets) are physical and are not scaled ([§9.7](#97-object-glyphs)).

### 9.3 Colour layers

A font's `threads` are its **colour layers**: a multi-colour font (appliqué,
shadow, two-tone) has one per colour, in sewing order, each with a default
thread colour. Glyph objects' `thread` and glyph stitch programs' `color` ops
name layer ids.

When text is set, all glyphs' first layer is sewn before any glyph's second
layer, and so on, unless a lettering override changes a letter's thread. A
lettering object's `layerThreads` maps layers to design threads; a layer it
does not map uses the lettering object's `thread`, or the layer's default.

### 9.4 Glyphs

```json
{
  "id": "A",
  "unicode": [65],
  "advance": 300,
  "bounds": [0, -381, 300, 0],
  "entry": [0, 0],
  "exit": [300, 0],
  "objects": [ ],
  "stitches": [ ]
}
```

| Member | Type | Required | Meaning |
|---|---|---|---|
| `id` | string | yes | unique within the font. RECOMMENDED: the character itself for single characters, `uniXXXX` otherwise, plus `.<suffix>` for alternates (`A.left`) |
| `unicode` | integer[] | yes | code points that map to this glyph; empty for an alternate form |
| `name` | string | no | |
| `form` | object | no | this glyph is a form of another: `of` (glyph id) and `kind` (`monogram-left`, `monogram-middle`, `monogram-right`, `initial`, `medial`, `final`, `isolated`, `alternate`, or other text) |
| `advance` | length | for object glyphs | advance width at `referenceHeight` |
| `bounds` | box | no | extent of the glyph at `referenceHeight` |
| `entry`, `exit` | point | no | where sewing enters and leaves the glyph, for joins and travel |
| `objects` | object[] | no | object glyph ([§9.7](#97-object-glyphs)) |
| `stitches` | stitch set[] | no | stitch glyph ([§9.5](#95-stitch-glyphs)) |
| `extensions` | object | no | |

A code point MUST NOT appear in more than one glyph's `unicode`. A glyph with
neither `objects` nor `stitches` is an empty glyph: it sews nothing and still
advances.

Coordinates are relative to the glyph's origin: on the baseline, at the left
edge of the advance box. With y down, a capital's top is at `y = -capHeight`.

### 9.5 Stitch glyphs

Most commercial embroidery alphabets are sold as stitches digitized at a few
fixed sizes. A stitch glyph holds one **stitch set** per size:

```json
{ "size": "1.5in", "advance": 290, "bounds": [4, -381, 286, 2],
  "program": { "ops": [{ "op": "color", "thread": "L1" }, { "op": "stitch", "xy": [4, 0, 30, -40] }] } }
```

| Member | Meaning |
|---|---|
| `size` | REQUIRED. A `stitchSizes` id |
| `advance` | REQUIRED. Advance width at that size |
| `bounds`, `entry`, `exit` | as for glyphs, at that size |
| `program` | REQUIRED. The stitches, at that size, in the glyph's coordinates |

Each `stitchSizes` entry has an `id`, a `height` (the reference height that set
was digitized at), an optional `label`, and an optional `scaleRange`
`[min, max]`, default `[0.9, 1.1]`.

To set a stitch glyph at size `S`, a renderer chooses the stitch size whose
`height` is nearest `S` by ratio, the one with the smallest `|ln(S / height)|`
(preferring the larger on a tie), and scales that set by `S / height`. It MUST NOT scale a set outside its `scaleRange`: a request outside
every size's range is refused, or offered at the nearest size that fits, with a
message. Scaling stitches changes their density, which is why the range exists.

A glyph with stitch sets SHOULD have one for every `stitchSizes` entry. A
renderer that needs a size the glyph lacks MAY use the glyph's nearest size,
within its range.

### 9.6 Setting text

For a line of text at size `S` (`k = S / referenceHeight`):

1. Each character maps to the glyph whose `unicode` contains it. With
   `fallbacks.case`, a character with no glyph uses its other case's glyph.
   Other missing characters are skipped with a warning. A space advances by
   `spacing.word × S` and is not a glyph.
2. Glyph *n+1*'s origin is glyph *n*'s origin plus its advance (× `k` for
   object glyphs; a stitch set's own advance × its scale), plus
   `spacing.letter × S`, plus the kerning value for the pair × `k`, plus the
   lettering object's `layout.letterSpacing × S`. When `spacing` leaves them
   out, `spacing.letter` is 0 and `spacing.word` is 0.3.
3. Lines are `spacing.line × S` apart (default `1.2 × S + lineGap × k`).
4. With `joins.type: "run"`, each glyph's `exit` is joined to the next glyph's
   `entry`, in the same layer, with a run of `joins.stitchLength`.
5. With `joins.type: "touch"`, a glyph's own strokes reach the next glyph: at
   the spacing of step 2 its `exit` lies on or near the next glyph's `entry`.
   Nothing is sewn between them. A renderer SHOULD NOT add space of its own
   between the letters, and where two of one thread touch it SHOULD go on from
   one to the next without a cut. A glyph with no `exit` or no `entry` does not
   join on that side.

Kerning pairs name glyph ids, not characters.

### 9.7 Object glyphs

An object glyph's `objects` are drawn at `metrics.referenceHeight` in the
glyph's coordinates. To set the glyph at size `S`, the renderer scales the
geometry by `k`, then generates stitches with physical parameters: the object's
own, then `sizeOverrides`, then `defaults`.

`sizeOverrides` is a list of `{ "maxSize": <length>, "defaults": { … } }`,
sorted by `maxSize` ascending. When setting at size `S`, the first entry with
`S ≤ maxSize` applies, over `defaults`. It is how a font asks for lighter
density or a different underlay at small sizes.

An object glyph MAY carry, per object, a cache for one size. The cache's
`sourceDigest` is the object's digest, and the cached stitches are at
`referenceHeight`. A renderer SHOULD only use such a cache when setting at
`referenceHeight`.

### 9.8 Hybrid glyphs

A glyph with both `objects` and `stitches` is hybrid. A program that cannot
generate stitches uses the stitch sets. A program that can SHOULD use the
objects at a size no stitch set covers, and MAY use a stitch set at a size
within that set's `scaleRange` ([§9.5](#95-stitch-glyphs)): the set is what the
font's maker generated from the objects, which another program's generator
need not reproduce.

A hybrid glyph's stitch sets are made from its objects, but nothing in the
file ties them together. An editor that changes a hybrid glyph's objects MUST
regenerate or remove its stitch sets.

### 9.9 Lettering converted from a source model

A font converted from a format with its own drawing model MAY carry, in
`font.lettering`, the source's lettering settings and every drawing of the
source, complete, in OEF terms: enough for a reader that implements the model
to sew the font exactly as the source program does, at any size.

| Member | Meaning |
|---|---|
| `model` | The drawing model the members follow. `bx` (Embrilliance BX fonts) is defined in [models/bx.md](./models/bx.md) |
| `designs` | Every drawing (design object) of the source, in the source's order, each with its `objects` (one per source element, in order) and the drawing's own members. A drawing no character uses is kept |
| `geometryPart` | The part (role `geometry`) holding the drawings' point lists, packed as [§5.5](#55-packed-programs) packs programs |
| other members | The model's lettering settings (spacing, sizes, kerning, the character map, ...) |

A glyph that sews one of the drawings names it with `design` (an index into
`designs`).

- A reader that implements the model SHOULD set the font from `lettering`
  when it can read it, and MUST fall back to the glyphs' `objects` and stitch
  sets ([§9.4](#94-glyphs)–[§9.8](#98-hybrid-glyphs)) when it cannot.
- A reader that does not implement the model ignores `lettering`: the glyphs'
  `objects` and stitch sets are the portable form of the same font, derived
  from it. A file made only for readers that implement the model (an
  application's internal copy) MAY leave the portable form out.
- `lettering` is the font: an editor that changes the font's drawings changes
  `lettering` (and regenerates the portable form), or removes `lettering`.

Member names follow this specification's conventions; the model's own
storage types are kept where the source distinguishes them, as the model's page
says. `lettering` replaces the withdrawn `oef.design` extension, which carried
the same data in the source's own vocabulary.

---

## 10. Conformance

### 10.1 Reader

A conforming reader:

- reads packages as in [§2](#2-package) and checks the `mimetype`, `manifest.json`
  and the document's required members;
- interprets units, coordinates and stitch programs as in [§4](#4-common-data-types)
  and [§5](#5-stitch-programs);
- displays or sews designs from cached and source stitch programs
  ([§8.3](#83-what-to-sew)) and fonts' stitch glyphs ([§9.5](#95-stitch-glyphs));
- ignores, without failing, unknown members, object types, ops, parts and
  extensions.

### 10.2 Editor

A conforming editor is a conforming reader that, when it rewrites a package:

- keeps unknown members, objects (in place), ops, parts and extension data;
- removes or regenerates caches it makes stale ([§5.4](#54-caches));
- updates `manifest.modified` and adds a provenance entry when it changes the
  work;
- writes `manifest.generator` as itself.

### 10.3 Generator

A conforming generator produces stitches from objects as [§6](#6-objects) and
[§9.7](#97-object-glyphs) describe. Generators differ, so OEF does not require
two generators to produce the same stitches from the same objects; it requires
that every parameter the file sets is honoured.

### 10.4 Converter

A conforming converter is a program that turns another format into OEF, or OEF
into another format, and follows [§11](#11-converters-and-source-files).

---

## 11. Converters and source files

### 11.1 Reading sources

This specification places no restriction on how a converter reads its sources.
Some formats are compressed, encrypted or obfuscated; whether and how a converter
reads one is a matter between the converter's author and the format's owner,
who may well publish a converter to OEF themselves.

- When a converter cannot read a source, or part of it, it MUST say so, and
  convert only what it read, saying what it left out.
- A converter SHOULD decide what a source is from its content wherever the
  format has a signature, not from its file name alone, so that a renamed file
  is read with the right reader.

### 11.2 What a converter records

- A provenance entry ([§3.1](#31-provenance)) naming the source format and file,
  RECOMMENDED with its `sha256`.
- The source's own title, author, copyright and licence, when it states them.
- RECOMMENDED: a sentence in the provenance entry's `notes` saying that the
  source file's licence applies to the package. Converting changes neither who
  owns a work nor what its licence allows ([§3.1](#31-provenance)), and a source
  that states no licence leaves the package's `license` empty, so the note is
  what tells the next reader. It is a statement, not a licence value.
- Everything it converted that this specification cannot represent, in an
  extension, rather than dropping it silently, when it is practical.

A converter MUST NOT embed the source file, or any part of it in the source's
own format, in the package it writes. A package is a translation into OEF: its
content is OEF objects, stitch programs, metadata, and extension data in that
extension's documented terms. A program that needs the source file again keeps
it beside the package, as its own file. A converter SHOULD carry the source's
design data, translated: what this specification can describe as objects, and
the rest in a documented extension, so the package keeps the design and not
only its stitches.

### 11.3 Converting out of OEF

A converter to a machine format generates or takes the stitches as
[§8.3](#83-what-to-sew) describes and encodes them for the target, splitting long
stitches and jumps. It SHOULD tell the user what the target cannot carry
(thread colours in DST, sequins, stops).

---

## 12. Security considerations

OEF files come from untrusted sources. Readers:

- MUST bound the decompressed size of each entry and of the whole package, and
  SHOULD reject an entry whose compression ratio is implausible (a "zip bomb");
- MUST treat entry names as data, never as file system paths, and MUST NOT
  extract an entry outside a target directory (see the name rules in
  [§2.1](#21-container));
- SHOULD bound JSON nesting depth, array lengths and string lengths;
- MUST NOT fetch a `uri` (font references, assets) without the user's consent,
  and MUST NOT execute anything from a package: OEF has no executable content.

---

## 13. Media types and identification

| | Design | Font |
|---|---|---|
| Extension | `.oed` | `.oef` |
| Media type | `application/vnd.oef.design+zip` | `application/vnd.oef.font+zip` |
| Magic | `PK\x03\x04` at offset 0, `mimetype` at offset 30, the media type at offset 38 | same |

The media types are not yet registered with IANA. Registration is planned before
1.0.

---

## Appendix A. Suggested defaults

Informative. A writer that leaves a parameter out gets the reader's default; these
are reasonable values for 40 wt thread on medium fabric, in millimetres.

| Parameter | Value |
|---|---|
| run `stitchLength` | 2.5 |
| satin `spacing` | 0.4 |
| satin `split.maxLength` | 7.0 |
| satin underlay | `center` for columns under 2 mm wide; `center` + `zigzag` (spacing 2.0, inset 0.4) wider |
| satin `compensation.absolute` | 0.2 |
| fill `pattern` / `angle` | `tatami` / 45 |
| fill `spacing` / `stitchLength` | 0.4 / 3.5 |
| fill `rowOffset` | 0.25 |
| fill underlay | `edge` (inset 0.5) + `tatami` (spacing 2.0, angle at right angles to the top rows) |
| ties | `lock`, 3 stitches of 0.5 |
| machine `trimJumpLength` | 3.0 |

## Appendix B. Extension registry

| Namespace | Owner | Purpose | Document |
|---|---|---|---|
| `oef.design` | withdrawn 2026-11-05 | was a converted font's design data in its source's own vocabulary; replaced by `font.lettering` ([§9.9](#99-lettering-converted-from-a-source-model)) | [extensions/oef.design.md](./extensions/oef.design.md) |
| `oef.editor` | this specification | an editor's own description of each object (the shape as drawn, fills and guides the core objects lack, travel), its settings and tracing images, bound to object digests so another program's edit invalidates it | [extensions/oef.editor.md](./extensions/oef.editor.md) |
| `oef.import` | this specification | how a font was assembled from separate stitch files: per-glyph source file, detected case and baseline | [extensions/oef.import.md](./extensions/oef.import.md) |
| `oef.personalization` | this specification | a personalised design's fields: which object each field sews, what was entered, and the exact font files it was sewn with | [extensions/oef.personalization.md](./extensions/oef.personalization.md) |
| `threadready.sewing` | ThreadReady | on a glyph of an `object` font: the shapes and settings ThreadReady sews the letter from, bound to the glyph's digest so another program's edit invalidates it. Version 2 marks which of density, pull compensation and underlay the font's maker set on each shape (`set`); the rest follow the height and the fabric the letter is sewn at. Version 1 marked none, and its letters keep every value they were written with. Where the thread is cut between shapes is not stored: it goes by what shows of it at the height sewn. Never required: the glyph's `objects` sew without it | none (private; read and written by ThreadReady) |

To add a namespace, open an issue or pull request against this specification
with the namespace, an owner, and a short public description of the data.

## Appendix C. Mapping from existing formats

Informative.

| Source | Becomes | Notes |
|---|---|---|
| Machine files: DST, PES, PEC, JEF, VP3, EXP, XXX, HUS, U01 and others | design with `stitches` objects ([§8.4](#84-stitch-only-designs)) | no objects to regenerate; threads from the file where it has them |
| Ink/Stitch SVG | design with objects | `inkstitch:` attributes map closely to object params |
| Embroidery fonts sold as one stitch file per letter | stitch font ([§9.5](#95-stitch-glyphs)) | case, size and baseline are inferred from the files ([extensions/oef.import.md](./extensions/oef.import.md)) |
| BX fonts (stitch type) | stitch font | |
| BX fonts (Digitizer / vector type) | hybrid font (objects, plus stitch sets at the font's own size), with `lettering` (`model: "bx"`) | every drawing and the lettering settings are in `lettering` ([models/bx.md](./models/bx.md)); the glyphs' objects are the portable approximation; the BX file is not carried ([§11.2](#112-what-a-converter-records)) |
| DesignShop OFM / OFA | design / object font | planned |

## Appendix D. Open questions for 0.1

1. **Stronger stitch compression.** Packed programs ([§5.5](#55-packed-programs))
   rely on the ZIP's DEFLATE for entropy coding. A dedicated entropy coder (for
   example, binned tANS as in Pcodec) could save more, at the cost of a codec
   every implementer must write.
2. **Fill pattern definitions.** `tatami` with `rowOffset` covers the common
   case. Decorative fill patterns (programmable fills) need a way to describe
   the penetration pattern of one tile.
3. **Kerning classes.** 0.1 has pairs only.
4. **Per-size kerning and spacing for stitch fonts**, whose sizes are separate
   digitizations.
5. **Font embedding in designs.** `font.uri` may point at `assets/`; should a
   design embed only the glyphs it uses?
6. **Lettering effects**: envelopes, per-line alignment, and vertical text.
7. **Registry of hoops and machines**, so `hoop.id` means the same everywhere.
