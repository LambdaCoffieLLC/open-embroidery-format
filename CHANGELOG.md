# Changelog

The Open Embroidery Format specification and its reference implementation.
In the 0.x series a change may break compatibility ([SPEC §2.5](./spec/SPEC.md#25-versioning)).
Files record the version they were written in (`manifest.json` → `oef`).

## Unreleased

- Published: the specification at <https://threadready.com/oef>, and the
  sources at <https://github.com/LambdaCoffieLLC/open-embroidery-format>.
- Added [`IMPLEMENTING.md`](./IMPLEMENTING.md), a guide for implementers, and
  [`examples/python/oef_read.py`](./examples/python/oef_read.py), a
  standard-library Python reader that is checked against the reference
  implementation.
- Added a settings reference for the `oef.editor` extension. Before, its
  values were defined only in ThreadReady Studio's source.
- `oef.editor`: a satin border along a `centerline` now has the `params.spacing`
  [SPEC §6.4](./spec/SPEC.md#64-satin) defines, the distance along one rail. Until
  2026-12-22 ThreadReady Studio wrote half of it. New optional members
  `satinSpacing` and `inheritedSpacing` tell the two apart; no version is raised.
- `oef.editor` version 4: pull compensation in lengths a side, automatic underlay
  and split satin as the editor sews them now; `olderSewing` on objects that keep
  the earlier way.
- `oef.editor` version 5: a font being drawn (its other characters, spacing and
  sample in the document data's `font`), and the extension on the objects and
  document of a font of kind `object`. And in `text`, `maxWidth`,
  `letterOrder`, `lineOrder`, `capitals`, `saved` and empty entries in `names`.
- `oef.editor` version 7: `olderSewing` may name `inner`, `chord` and `guides`, and
  `text.olderLetters` marks lettering of an earlier version. `text.join`: how far a
  script's letters are set into one another. `text.slant`: how far letters lean.
- `oef.editor` version 7, in `text.layout`: `path` (text along a line, also written as
  the object's `layout.kind` `path`) and `stacked`. And in an object's `layout`:
  `baselineOnly` and `monogramFrame`. All optional.
- `oef.editor` version 7: a thread's `record.weight` sets the spacing an object leaves
  out (`weight` in `olderSewing`: it does not), and `garmentColor` on the design is the
  color of what it is sewn on.
- Registered `threadready.sewing`, ThreadReady's own data on a font's glyphs.
- `threadready.sewing` version 2: each shape lists what the font's maker `set` of
  its density, pull compensation and underlay; what is not listed follows the
  height and the fabric the letter is sewn at. A satin border's width is written
  without its pull compensation, which is in `pull`. `cutFrom`, the height from
  which thread between two shapes was cut, is no longer written or read: that goes
  by what shows of the thread at the height sewn. Version 1 is still read.
- `oef.editor` on an exported font: `font.cleanFrom`, the least height its letters
  were measured to sew cleanly at; and `stem`, `overshoot` and `kerningGroups`, on
  a font being drawn too. `fromLetter` on an object of a font: the other letter's
  shape it follows. All optional.
- `oef.editor` on a font: `ownLeft`, the glyphs copied from another whose left
  space was set by itself; and a glyph in `automatic` whose outermost shape
  follows another letter's has that letter's space after it. `slant`, how far the
  letters lean, which they are checked along.
- `joins.type` `touch`, for a script whose letters are drawn to meet: the glyphs'
  `entry` and `exit` say where, and nothing is sewn between them
  ([SPEC §9.6](./spec/SPEC.md#96-setting-text)). `oef.editor` on a font: `joints`,
  the points its maker set.
- `oef.editor`: `column.ends`, the shapes of a satin column's ends and the rails it
  had with square ones. Optional: the shapes are in the rails already.

## 0.1 (draft), 2026-11-04 onward

The first draft. The format is still at version `0.1`: the changes below
were made while it was a draft, and no file version was raised for them.

- **2026-12-21**: `oef.editor` extension version 3 (satin column rails,
  hand-placed jumps, ruler guides, hoopings, tracing image placement).
- **2026-12-09**: a converted BX font keeps its `basepos` in `font.lettering`
  (the `bx` model).
- **2026-11-09**: `oef.editor` version 2.
- **2026-11-06**: arc, envelope and monogram lettering layouts.
- **2026-11-05**: `font.lettering` and the `bx` drawing model
  ([§9.9](./spec/SPEC.md#99-lettering-converted-from-a-source-model)) replace
  the `oef.design` extension, which is withdrawn. Metadata states that a
  converted file keeps its source's licence. The `oef.editor` (version 1),
  `oef.import` and `oef.personalization` extensions are added.
- **2026-11-04**: first draft. The package, metadata, stitch programs, packed
  programs (`stitches.bin`), objects, designs (`.oed`), fonts (`.oef`),
  extensions, conformance, JSON schemas, and the TypeScript reader, writer
  and validator.
