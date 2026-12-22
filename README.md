# @threadready/oef

The **Open Embroidery Format** (OEF): an open file format family for embroidery,
and this package, its zero-dependency reference reader, writer and validator.

- **`.oed` design files** hold a design as editable embroidery objects (runs, satin
  columns, fills, appliqué, lettering, groups, imported stitch blocks), with the
  stitches generated from them optionally cached alongside.
- **`.oef` font files** hold an embroidery alphabet whose glyphs are objects,
  stitches digitized at fixed sizes, or both.

Both are a ZIP of JSON documents with nothing encrypted or obfuscated. The
specification is [`spec/SPEC.md`](./spec/SPEC.md), also published at
<https://threadready.com/oef>.

New to the format? Start with [`IMPLEMENTING.md`](./IMPLEMENTING.md), a short
guide to reading and writing the files in any language, with a working Python
reader.

## Status

**Draft 0.1.** The format and this API may change before 1.0, and 0.x
versions make no compatibility promise. Changes are listed in
[`CHANGELOG.md`](./CHANGELOG.md).

## Where it lives

| | |
|---|---|
| Specification | <https://threadready.com/oef> |
| Source | <https://github.com/LambdaCoffieLLC/open-embroidery-format> (issues and comments on the spec go here) |
| npm | `@threadready/oef`: not on the public registry yet; install from the repository (`npm install github:LambdaCoffieLLC/open-embroidery-format`, which builds it) |
| Rust | `oef-codec` ([`rust/`](./rust/README.md)): not on crates.io yet; depend on it through git |

The format is developed in ThreadReady's monorepo (`packages/oef`) and
mirrored to the public repository, which holds the same files. The package
imports nothing from the rest of ThreadReady.

## Licences

- Code and JSON schemas: [Apache License 2.0](./LICENSE).
- Specification (`spec/`): [Creative Commons Attribution 4.0](./spec/LICENSE).

Anyone may implement OEF, in any software, open or closed.

## Contents

| Path | What |
|---|---|
| `spec/SPEC.md` | the normative specification |
| `schemas/*.schema.json` | JSON Schema (draft 2020-12) for every JSON part, `$id`s `urn:oef:0.1:schema:{common,manifest,metadata,design,font}` |
| `examples/design/` | a complete `design.json` (every object type) and its `metadata.json` |
| `examples/font/` | a tiny hybrid `font.json` (objects and one stitch size, kerning, a monogram form) and its `metadata.json` |
| `src/` | the reference implementation (TypeScript, ESM, no runtime dependencies, runs in browsers and Node 18+) |

## API

Everything is exported from the package root, and every function is synchronous.

### Reading

```ts
import { readOefPackage, readOefDesign, readOefFont, sniffOefType } from '@threadready/oef';

sniffOefType(bytes);                  // 'design' | 'font' | null, from the first 70 bytes
const pkg = readOefPackage(bytes);    // OefDesignPackage | OefFontPackage
const design = readOefDesign(bytes);  // throws if the file is a font
const font = readOefFont(bytes, {
    allowNewerMinor: false, // 0.x: refuse anything but 0.1 unless set (then warn)
    strict: true,           // refuse a misplaced/compressed mimetype, wrong manifest.document, missing metadata.json
    validate: false,        // run validatePackage and throw OefValidationError on errors
    maxEntrySize: 256 * 1024 * 1024, maxTotalSize: 1024 * 1024 * 1024, maxCompressionRatio: 1000,
    onWarning: (message) => console.warn(message),
});
```

A package is `{ type, manifest, metadata, document, parts }`; `parts` holds every
other entry as bytes (`{ path, mediaType, role, namespace?, data }`). Reading keeps
everything it does not understand (unknown members, object types, stitch ops,
parts and part roles), so `writeOefPackage(readOefPackage(bytes))` loses nothing.

Packed stitch programs (§5.5, below) are expanded as they are read: in memory every
program has `ops`, wherever it is (object caches, `stitches` objects at any depth,
the design cache, glyph objects, glyph stitch sets). The `stitches` parts they came
from are not kept in `parts`, nor listed in the in-memory `manifest.parts`. A packed
program that cannot be decoded is an `OefError` naming its JSON Pointer, e.g.
`font.json#/glyphs/12/stitches/0/program: the packed program in "stitches.bin" is
malformed: unknown record tag 0x07 at byte 18342`.

Files come from untrusted sources (§12), so reading also checks, after expanding
packed programs, the shape every reader computes with (`assertDocumentShape`, in
`shape.ts`): a positive `unitsPerMm` (§4.1) and `metrics.referenceHeight` (§9.2);
threads, objects (at any depth), glyphs, stitch sizes and stitch sets that are
objects with the members readers use; stitch programs whose `ops` is an array of
op objects, with `xy` an even number of numbers and `color` naming a thread
(`stitchProgramProblem`); well-formed kerning pairs, size overrides, spacing,
hoop and machine settings; and `manifest.extensionsRequired` as a list of
namespaces. Anything else is an `OefError` naming its JSON Pointer, e.g.
`font.json#/glyphs/0: must be a glyph object, not null`. Optional members that are
`null` count as absent, and unknown members, object types and ops still pass
(§10.1). This is the floor below which a file cannot be read, not validation:
`validatePackage` checks every rule. Every error the reader raises, `ZipError`
included, is an `OefError`.

`requiredExtensions(manifest)` lists the namespaces a package requires and
`unsupportedRequiredExtensions(manifest, understood)` those a reader does not
understand: such a reader must not present its own stitch generation for the
package as faithful, and may still sew cached stitches (§2.4).

### Writing

```ts
import { createDesignPackage, writeOefPackage } from '@threadready/oef';

const pkg = createDesignPackage(document, {
    metadata: { title: 'Logo', license: { spdx: 'CC-BY-4.0' } },
    parts: [{ path: 'thumbnail.png', mediaType: 'image/png', role: 'thumbnail', data: png }],
    generator: { name: 'My Editor', version: '2.1' }, // default: this library
    created: '2026-11-04T18:30:00Z',                  // default: now; null leaves it out
});
const bytes = writeOefPackage(pkg, {
    pretty: false,
    compression: (path) => (path.startsWith('assets/') ? 'store' : undefined),
    packStitches: true, // pack stitch programs into stitches.bin (§5.5); default true
    packMinPoints: 16,  // leave programs with fewer points inline; default 16
    deflateLevel: 9,    // 1 (fastest) to 9 (smallest); default 9
});
```

`createFontPackage` is the same for fonts. The writer puts `mimetype` first and
stored, then `manifest.json`, `metadata.json`, the document, `stitches.bin` when
it packed any programs, and the parts. It
regenerates the manifest's `parts` and `extensionsUsed` from the content (keeping
`extensionsRequired`, unknown members and unknown members of part entries), takes
ZIP timestamps from `manifest.modified` (else 1980-01-01 00:00), stores media
that is already compressed (PNG, JPEG, ZIP-based types) and deflates the rest.
The same package always gives the same bytes. It refuses non-finite numbers,
unsafe or reserved part paths, and a manifest that disagrees with the package type.
`refreshManifest(pkg)` and `collectExtensionsUsed(pkg)` expose the regeneration.

### Packed stitch programs

Stitch coordinates are most of a font or a large design, and as JSON numbers they
are several times larger than they need to be. By default `writeOefPackage` packs
every stitch program it can into one part, `stitches.bin` (role `stitches`, media
type `application/octet-stream`), and leaves a reference in the JSON in place of
`ops`; every other member of the program stays:

```json
{ "generator": { "name": "ThreadReady Engine" }, "sourceDigest": "sha256:…",
  "packed": { "part": "stitches.bin", "offset": 18342, "length": 2210 } }
```

The part is the programs' records one after another, in document order. A record
is a tag byte and its payload: `0x01` stitch, `0x02` jump, `0x03` sequin (then `n`,
an unsigned LEB128 varint, and `n` points), `0x04` trim, `0x05` stop (no payload),
`0x06` color (then the 0-based index of the thread in the document's `threads`).
A point is `dx`, `dy`: zigzag LEB128 varints of the difference from the program's
previous point, starting from (0, 0). Varints are at most 5 bytes and 32 bits.

A program is packed when it has at least `packMinPoints` points, every coordinate
is an integer (with 32-bit differences), and every op is one the records hold
exactly: no `stop` with a `reason` or `message`, no `sequin` with a `size`, no
`color` naming a thread outside `threads`, no unknown op, no extra members on an
op. Anything else stays inline, so nothing is lost. Packing changes the bytes,
not the package: `readOefPackage(writeOefPackage(pkg))` gives the same programs
back, and digests (computed over the expanded `ops`) do not change. The output is
deterministic. If `pkg.parts` already has a `stitches.bin`, the writer picks
`stitches-2.bin` and so on.

On four converted commercial fonts this cut the compressed font document by 3 to
5 times (Roboto Extra Bold 592 KiB to 196 KiB; a 69-glyph, 5-size script font
1,614 KiB to 303 KiB), and reading got 2 to 5 times faster.

The codec is exported for tools and other implementations: `encodePackedOps(ops,
threadIds)`, `decodePackedOps(bytes, threadIds, start, end)` (strict: unknown tags,
`n` of 0, overlong or over-32-bit varints, out-of-range thread indexes and records
past `end` all throw), `packedOpsProblem(ops, threadIds)` (why ops cannot be packed,
or `null`), `packDocument(type, document, { part, minPoints })`,
`mapStitchPrograms` / `forEachStitchProgram` (every place a program can be),
`zigzagEncode`, `zigzagDecode`, `PACKED_TAGS`. `tests/helpers/oef_unpack.py` is a
standalone Python reader for packed programs (standard library only), which the
tests check against this one.

### Validating

```ts
import { validatePackage, validateDesignDocument, validateFontDocument,
         validateManifest, validateMetadata, hasErrors } from '@threadready/oef';

const issues = validatePackage(pkg);
// [{ severity: 'error', part: 'design.json', path: '/objects/3/thread', message: 'thread "t9" is not defined' }]
// `part` is the package part the path points into, or "parts" for pkg.parts itself.
if (hasErrors(issues)) { /* … */ }
```

Paths are JSON Pointers. **Errors** are breaches of what the spec states as MUST or
as a member's type: required members, finite numbers, id rules and uniqueness,
thread and colour-layer references, strict path data, `xy` arrays, satin geometry,
font `kind` against glyph contents, stitch sizes, code points, `form.of`, kerning
glyph ids, the manifest's parts list. **Warnings** are cheap SHOULD checks (stale
or undigested caches, open fill shapes, lettering without cached stitches,
stitches longer than `machine.maxStitchLength`, missing stitch sets) and things a
reader skips: unknown object types, ops and enum values.

The schemas check structure only and are stricter about enum values (a 0.1 schema
rejects a value 0.1 does not define, where the validator warns); unknown object
types and ops validate against the generic definitions.

```ts
import { createRequire } from 'node:module';
import Ajv2020 from 'ajv/dist/2020.js';

const require = createRequire(import.meta.url);
const ajv = new Ajv2020({ strictRequired: false });
for (const name of ['common', 'manifest', 'metadata', 'design', 'font']) {
    ajv.addSchema(require(`@threadready/oef/schemas/oef-${name}.schema.json`));
}
const valid = ajv.getSchema('urn:oef:0.1:schema:design')!(document);
```

### Path data

```ts
import { parsePathData, formatPathData, normalizeSvgPathData } from '@threadready/oef';

parsePathData('M 0 0 L 100 0 Q 120 0 120 20 Z');   // [{ type: 'M', x: 0, y: 0 }, …]; throws OefPathError outside the subset
formatPathData(commands, { precision: 2 });         // shortest numbers, -0 written as 0
normalizeSvgPathData('m0 0h10v10a5 5 0 0 1-5 5z');  // any SVG path data → strict subset (arcs become cubics)
```

### Stitch programs

`programBounds(program, { includeJumps })`, `countPenetrations`, `countOps`,
`transformProgram(program, [a, b, c, d, e, f])`, `splitProgramByColor`,
`concatPrograms`, `iterateProgram(program, { thread })` (every needle position
with its thread), `applyTransform`, `composeTransforms`.

### Lower level

- Digests (§4.8): `objectDigest`, `glyphDigest`, `designDigest`, `digestJson`,
  `digestBytes`, `objectDigestForm`, `isCacheCurrent`; `canonicalJson` (RFC 8785),
  `sha256`, `sha256Hex`, `utf8Encode`, `utf8Decode`.
- ZIP: `writeZip(entries, { compression, modified, level })`, `new ZipReader(bytes, limits)`
  (`entries`, `get`, `has`, `read`), `readZip`, `zipNameProblem`, `dosDateTime`,
  `deflateRaw(data, { level })`, `inflateRaw`, `crc32`. The reader refuses encryption, ZIP64,
  multi-disk archives, unsafe or duplicate names, overlapping entries,
  implausible compression ratios and oversized entries before inflating
  anything, and checks every CRC-32.
- DEFLATE: `deflateRaw` does LZ77 with hash chains over the whole 32 KiB window and
  lazy matching (zlib's parameters for each level), then writes each block of up to
  16,383 symbols as whichever of stored, fixed-Huffman or dynamic-Huffman is
  smallest, with length-limited canonical codes. At its default level 9 its output
  is within 0.1% of zlib's level 9 (usually a little smaller); it compresses JSON at
  about 5 MB/s and packed stitches at 12 to 24 MB/s in Node, and `inflateRaw`
  decompresses at about 150 MB/s.
- Errors: `OefError` (and `OefValidationError`, with `issues`), `ZipError` (an `OefError`), `OefPathError`.
- Shape: `assertDocumentShape(type, document, where?)`, `stitchProgramProblem(program)`;
  extensions: `requiredExtensions`, `unsupportedRequiredExtensions`.

## Tests

```bash
npm install
npm run build       # dist/ (the export tests import the built package)
npm test            # vitest
npm run typecheck
cd rust && cargo test
```

In ThreadReady's monorepo the same scripts run as
`pnpm --filter @threadready/oef build|test|typecheck`; `dist/` is what
`@threadready/engine` consumes.

The ZIP tests check interoperability with Python's `zipfile` and the system
`zip`/`unzip` when they are installed, the DEFLATE tests check that Node's and
Python's `zlib` decompress everything `deflateRaw` produces, and the packed-program
tests run `tests/helpers/oef_unpack.py`; each skips those checks when the tool is
missing.
