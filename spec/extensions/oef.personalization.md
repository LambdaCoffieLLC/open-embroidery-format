# Extension `oef.personalization`

| | |
|---|---|
| Namespace | `oef.personalization` |
| Owner | published with this specification |
| Status | experimental, version 1 |
| Required to sew | no: never listed in `extensionsRequired` |
| Reference implementation | ThreadReady's order files, `packages/web/src/lib/embroidery/order-design-file.ts` (writer; ThreadReady's own source, not public) |

## Purpose

Records what a **personalised design** was made from: a design with fields a
customer fills in (a name, initials, a tagline), sewn in fonts the shop chose,
and ordered. A design file ([SPEC §8](../SPEC.md#8-design-files-oed)) written
for such an order keeps the sewn result as stitches and, in this extension, the
fields, what was entered in each and the font file each was sewn with, so a
person or a later tool can tell what the stitches say, and which font bytes
made them, without re-running the program that laid the lettering out.

The generic content of the design is complete without it: the stitches are the
ones the order sews ([SPEC §8.4](../SPEC.md#84-stitch-only-designs)), one
`stitches` object per field that sewed anything, in sew order, after one for
the design's art when it has any. A reader that ignores the extension sews the
design exactly as it would with it.

The fields are not OEF `lettering` objects: personalised lettering can have
envelopes, letters moved by hand and monogram letter forms that this version of
the specification can't describe ([SPEC Appendix D](../SPEC.md#appendix-d-open-questions-for-01),
item 6). Re-rendering
or correcting the order is left to the program that made it.

## Where it appears

- `design.json` → `extensions["oef.personalization"]`: every field, what was
  entered, and the fonts.
- each `stitches` object made from a field or the art →
  `extensions["oef.personalization"]`: which field (or the art) it is.

It is **not** bound data ([SPEC §7.3](../SPEC.md#73-rules)): it describes the
order the stitches were made for. An editor that changes a field's stitches
keeps the extension or drops it; a program that re-sews a field from its value
writes a new design.

## Document members

| Member | Type | Meaning |
|---|---|---|
| `version` | integer | `1` |
| `design` | object | optional: the template the order was made from, `id` and `name` (either may be null), as the writing program names it |
| `fields` | object[] | one per field of the order, in the template's order, including fields left empty |
| `fonts` | object[] | every font file the design was sewn with: `assetId`, `digest` |

Each `fields` entry:

| Member | Type | Meaning |
|---|---|---|
| `key` | string | the field's key, unique in the design |
| `label` | string | optional: the field's label as the customer saw it |
| `value` | string | what was entered (may be empty; lines are separated by `\n`) |
| `object` | string or null | the `id` of the `stitches` object that sews the field, or null when it sewed nothing (empty) or the design is not cut by field (below) |
| `font` | object or null | the font file the field was sewn with (`assetId`, `digest`), or null for a field without lettering |

Each font (in `fonts`, and a field's `font`):

| Member | Type | Meaning |
|---|---|---|
| `assetId` | string | the writing program's id for the font file |
| `digest` | string or null | `sha256:` + hex of the font file's bytes ([SPEC §4.8](../SPEC.md#48-digests)): the platform's `.oef` copy when it has one, else the file as uploaded. Null when it wasn't recorded (orders made before fonts were pinned) |

## Object members

| Member | Type | Meaning |
|---|---|---|
| `field` | string | the field this object sews (its `key`) |
| `value` | string | what was entered in it |
| `font` | object or null | as in the document's `fields` |
| `art` | object | instead of `field`: this object sews the design's art (a library stitch file), `assetId` (string or null) |

An object carries either `field` or `art`.

## Objects and stitches

When the writer knows where each field begins in the sewn sequence, the design
holds one `stitches` object per field that sewed anything, with the ids
`field-<key>`, preceded by one with the id `art` when stitches come before the
first field. A colour change or thread break at a field's start belongs to that
field's object. When it doesn't know (a design rebuilt from an order recorded
before the boundaries were), the design holds one object per colour block as
[SPEC §8.4](../SPEC.md#84-stitch-only-designs) recommends, every `object` is null,
and no object carries this extension.

## Stability

Experimental. Members may be added in later versions; `version` changes when
a member's meaning does. Programs must not rely on the extension to sew.
