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
