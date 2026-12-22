# Extension `oef.design`

> **Withdrawn 2026-11-05.** Converters no longer write this extension and ThreadReady's engine no
> longer reads it. A converted font now carries the same data as OEF members, `font.lettering`
> ([SPEC.md §9.9](../SPEC.md#99-lettering-converted-from-a-source-model), model `bx`:
> [models/bx.md](../models/bx.md)). This page is kept as the record of what the extension was.


| | |
|---|---|
| Namespace | `oef.design` |
| Owner | published with this specification |
| Status | experimental, version 1 |
| Required to sew | no: never listed in `extensionsRequired` |
| Reference implementation | ThreadReady's engine, `packages/engine/src/oef/bx-design-model.ts` (the parts), `bx-import.ts` (writer), `oef-font.ts` (reader); ThreadReady's own source, not public |

## Purpose

A font converted from a design-based source keeps its **full design data** in
this extension: every element's geometry and stitch parameters and the font's
lettering settings, in the source's own object model. The font member `model`
names that model; version 1 defines `"bx"`, the object model of Embrilliance BX
fonts. A reader that implements the model's renderer sews the converted font
exactly as the source sewed: the same stitches at every size, the same lines
(Nearest Point, envelope warps, small-size adjustments), the same response to
lettering settings. The reference implementation does.

It is a translation, not the source file ([SPEC §11.2](../SPEC.md#112-what-a-converter-records)):
there are no bytes in the source's format, no compressed stream, no name
dictionary. Every value is a JSON value, every point list numbers. What the
source stores that is not design data (the source application's window state,
selection, thumbnails, file paths, container header, publisher data, which is
in `metadata.json`) is left out.

**Readers that don't implement the model ignore it.** The font's generic
content ([SPEC §9](../SPEC.md#9-font-files-oef)) stands on its own: objects for
every glyph they can describe, and stitch sets at the font's own size. The
parameter names are the source model's own, documented here and at the
reference implementation's call sites; they are that model's renderer input,
not a general model every program is expected to implement. An editor that does
not understand the namespace keeps the data ([SPEC §7.3](../SPEC.md#73-rules));
because it is bound data, an editor that changes a glyph MAY drop that glyph's
binding, and a reader never uses a binding that no longer holds (below).

## Where it appears

- `font.json` → `extensions["oef.design"]`: what the model is and where
  its parts are.
- each glyph → `extensions["oef.design"]`: the glyph's **binding** to its
  design object.
- two parts under `extensions/oef.design/` (manifest role `extension`,
  namespace `oef.design`):
  - `design.json` (`application/json`): the model;
  - `points.bin` (`application/octet-stream`): its point lists, packed.

## Font members

| Member | Type | Meaning |
|---|---|---|
| `version` | integer | `1` |
| `model` | string | the object model the parameters follow: `"bx"` |
| `part`, `partDigest` | string | path of `design.json`, and the digest of its bytes (`sha256:` + hex over the raw bytes). The bindings are only valid against these bytes |
| `pointsPart`, `pointsDigest` | string | the same for `points.bin` |
| `fontType` | string | `digitizer` (vector outlines, re-sewn at any size) or `stitch` (stored stitches at one size) |
| `nativeHeight` | number | the font's own height, 0.1 mm: the size its glyphs are sewn at, and `metrics.referenceHeight` at import |
| `sourceDigest` | string | the font-level binding: `sha256:` + hex of the JCS form, with `null` members removed, of `{unitsPerMm, kind, metrics, sizes, stitchSizes, spacing, threads (each without its extensions), defaults, sizeOverrides, kerning, joins, fallbacks}` from the font document when it was written |

## Glyph members (the binding)

| Member | Type | Meaning |
|---|---|---|
| `object` | integer | index of the glyph's design object in the model's `objects`; absent for an empty glyph |
| `sourceDigest` | string | the glyph digest ([SPEC §4.8](../SPEC.md#48-digests)) when the binding was written |
| `advance` | number | the glyph's `advance` when written |
| `stitchesDigest` | string | for a glyph with no objects: the digest (JCS) of its `stitches` when written. Its stitch sets are its generic content, so they bind it |
| `chars` | string[] | character keys the glyph serves that are not one code point (alternate forms such as `a\|"Loop1"`); the glyph's `unicode` is empty for those |
| `emptyAtOrigin` | `true` | the source's empty design: nothing is sewn and the line starts over (the next glyph is laid as if this one stood at the line's origin) |

### When a binding holds

A reader MAY use the model for a glyph only when **all** of these are true:

1. both parts match their digests;
2. the font's `sourceDigest` matches the font document;
3. the binding's `sourceDigest` equals the glyph's current glyph digest;
4. when `advance` is present, it equals the glyph's current `advance`;
5. when `stitchesDigest` is present, it equals the digest of the glyph's current
   `stitches` (and a glyph with no objects whose binding lacks it never holds).

Otherwise the glyph is set from its generic content. A failure of rule 1 or 2,
an unknown `version`, a missing part, or a model this reader cannot read means
the whole extension is ignored. A character the source serves that no glyph
serves any more is not served; a code point added to a glyph whose binding
holds is served by that glyph's design object.

## `design.json`

```json
{
  "version": 1,
  "font": {
    "name": "Roboto Extra Bold",
    "letterSpacing": 5, "wordSpacing": 5, "height": 500, "defaultSize": 500,
    "outlineKerning": false,
    "groups": [["A", 1], ["B", 2]],
    "settings": [["FontNCPAllow", { "int": 2 }]]
  },
  "objects": [
    {
      "params": [["sTyp", "Digitizer"], ["desname", "Design"]],
      "elements": [
        {
          "params": [["gentype", "column"], ["density", 4.5], ["US", { "int": 3 }]],
          "lists": [{ "type": "outline", "at": 0 }, { "type": "incl", "at": 812 }],
          "threads": [{ "name": "Cardinal Red", "colorref": 4459, "params": [] }]
        }
      ]
    }
  ]
}
```

| Member | Meaning |
|---|---|
| `font.name` | the source font's name |
| `font.letterSpacing`, `font.wordSpacing` | letter and word spacing, percent of the size |
| `font.height`, `font.defaultSize` | the font's height and default size, 0.1 mm |
| `font.outlineKerning` | kern each letter against the line so far from the outlines |
| `font.groups` | character group name → the group id the character's design object's elements carry (`grp`) |
| `font.settings` | the font-level sewing settings: `FoamFont` (a 3D-foam font: satin density 4.0, columns keep their own underlay), `FontNCPAllow` (1 turns Nearest Point off), and the size range and kind flags `minsz`, `maxsz`, `intraRHS`, `monogram`, `SAFont`, `expFont` |
| `objects[]` | the design objects, in the source's order; a glyph binding names one by index |
| `objects[].params` | the object's parameters |
| `objects[].elements[]` | its elements (satin column, fill, run, motif, appliqué, …) in sewing order |
| `elements[].params` | the element's parameters: its kind (`gentype`), density, angles, stitch lengths, underlay, compensation, ties, splits and the renderer's switches |
| `elements[].lists[]` | its point lists: `type` (`outline`, `hole0`…, `incl` inclination lines, `ss` satin spine, `brch`/`brchee` branches, `xfrm` the design's basis, `original` stored stitches, …), the points (`at`, or inline `xy` and `flags`), and the list's own `params` |
| `elements[].threads[]` | its thread designs: `name`, `colorref` (Windows `0x00BBGGRR`), `params` |
| `elements[].motif` | a motif element's link or tile template, decoded: its points, `width`, `height`, `gap`, `rot`, `designSpan`, `ss` (the stamp's entry and exit), `stitchSpan`, `fillElements` (a tile's fills: `outline`, `angle`, `density`, `stitchLength`), `designBox`. Its parameter `motf` is then the marker `"motif"` |

Parameters are `[name, value]` pairs in the source's order; names compare
ignoring ASCII case, and the first of a name wins. A value is:

| JSON | Means |
|---|---|
| a number | a 32-bit float (`0` is also integer 0: the same bits) |
| `{ "int": n }` | a 32-bit integer |
| a string | printable ASCII text (stored with one terminating NUL) |
| `{ "ints": [n, …] }` | a list of 32-bit integers |
| `{ "bytes": "<base64>" }` | anything else |

The forms are exact: a reader gets back the very bytes the renderer was built to
read, whichever form a value takes.

Points are in the source's design units, y up. A glyph is placed by its source
scale (0.1 mm per design unit, derived from the object's `xfrm` list) and its
bearings, as the source's reader does. Node flags mark bezier anchors and
handles, soft points of a flattened curve and subpath starts.

## `points.bin`

Each point list is a record at the byte offset its list's `at` gives:

1. the point count, an unsigned LEB128 varint;
2. `1` when node flags follow, else `0` (a varint);
3. per point, the zigzag LEB128 varint difference from the previous point,
   x then y, starting from (0, 0);
4. when flagged, per point, the zigzag varint flags.

(The varints are those of packed stitch programs, [SPEC §5.5](../SPEC.md#55-packed-programs),
here up to 33 bits.) A list with a coordinate or flag that is not a whole 32-bit
number is written inline as `xy` (and `flags`) instead.

## Versioning

`version` is `1`. A change that an older reader would misread gets a new
version; a reader that does not know the version ignores the extension and
reads the generic content. Members a reader does not know are ignored.
Unreleased drafts carried the source file itself; that is what
[SPEC §11.2](../SPEC.md#112-what-a-converter-records) now forbids.
