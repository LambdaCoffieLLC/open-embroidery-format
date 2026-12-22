# Extension `oef.editor`

| | |
|---|---|
| Namespace | `oef.editor` |
| Owner | published with this specification |
| Status | experimental, version 3 |
| Required to sew | no: never listed in `extensionsRequired` |
| Reference implementation | ThreadReady Studio, `packages/studio/src/project/oed-file.ts` (writer and reader; ThreadReady's own source, not public) |

## Purpose

A design editor saves its project as an `.oed` ([SPEC §8](../SPEC.md#8-design-files-oed)):
its regions as OEF objects, each with the stitches the editor sews for it, and
the whole design's stitches. Some of what the editor needs to reopen the
project exactly is not OEF content: fills and outlines OEF has no type for
(cross-stitch, motif, echo, the decorative outlines), the outline and holes
as they were drawn (with elliptical arcs), guide lines, how the editor
travels between objects, push compensation, the editor's own groups, changes
to single letters, where imported stitches came from, a satin column's rails
as drawn, the jumps in hand-placed stitches, what an object is in a patch, the
editor's helper marks, ruler guides, a split of the design over several
hoopings, the settings it applies to new objects, and the images the design
was traced from. This extension carries them.

The generic content stands on its own. Every object sews from its cache in any
reader ([SPEC §5.4](../SPEC.md#54-caches)), and an object the editor generates
from parameters OEF has (fill, run, satin, lettering) carries those
parameters, so a reader with a stitch generator can re-sew it. A reader that
ignores the extension sews the design exactly as the editor did.

**Bound data.** The data on an object describes that object as the editor made
it. It carries the object's digest ([SPEC §4.8](../SPEC.md#48-digests)) and is
used only while the object is unchanged
([SPEC §7.3](../SPEC.md#73-rules)): when another program edits the object,
the editor reopens it from its OEF members, and its own settings for it go
back to their defaults.

## Where it appears

- `design.json` → `extensions["oef.editor"]`: the editor's settings for the
  design, and its tracing images.
- each top-level object → `extensions["oef.editor"]`: the editor's own
  description of the object.
- each thread → `extensions["oef.editor"]`: the thread record as the user
  entered it.
- tracing images as parts under `assets/` (role `asset`,
  [SPEC §2.3](../SPEC.md#23-parts)).

Lengths are in document units ([SPEC §4.1](../SPEC.md#41-units)), points are
`[x, y]` ([SPEC §4.7](../SPEC.md#47-points-and-boxes)) and angles are in
degrees ([SPEC §4.2](../SPEC.md#42-coordinates-and-angles)), as in the rest of
the document.

## Design members

| Member | Type | Meaning |
|---|---|---|
| `version` | integer | `3` (`2` from 2026-11-09 to 2026-12-21, `1` before). See [Versioning](#versioning) |
| `unitsPerMm` | number | the document's `unitsPerMm` when the data was written. The data, and every object's and thread's, holds only while the document's is the same |
| `layerOrder` | string[] | object ids in the editor's layer order, when it is not the order of `objects` (the sewing order: an editor may group colours or plan the route). Ids no object has are ignored; objects it leaves out keep their sewing order, after the ones it lists |
| `newObjects` | object | what the editor gives a new object: `thread` (a thread record, below), `fill` and `stroke` (types, below), `underlay` (kinds, below), `compensation` (`pull`, `push`), `connection` (below) |
| `sewing` | object | the editor's sewing switches: `ties` (tie in and out at each object; the objects' `tieIn` and `tieOut` say the same, unless an object sets its own in `finishing`), `planOrder` (the editor reorders objects to shorten travel; `objects` and the design's stitches are in the order it chose), `removeOverlap` (boolean: the part of a fill that a fill sewn later covers is left out of the design's stitches; the objects, their shapes and their own caches are whole), `overlapMargin` (optional length: how much of the covered part is still sewn under the cover's edge when `removeOverlap` is on; absent means 1 mm), and `fabric` (optional string: the fabric the editor sewed the design for, which gives the stitch values an object doesn't set itself; absent means the editor's baseline. The objects' own stitches already have it applied) |
| `backdrop` | object | a raster image to trace over: `part` (its path under `assets/`, absent when there is none), `opacity` (0 to 1) and, since version 3, the optional `placement`: `{ "x", "y", "width" }`, the point the middle of the image is at and the image's width (a length, more than 0; the reference implementation keeps it between 5 mm and 1 m); its height follows from the image's shape. Absent, or not three finite numbers: the image has no stated size (below) |
| `artwork` | object | vector artwork (SVG) the design was traced from: `part` and `opacity`, as for `backdrop` |

| `rulerGuides` | object[] | optional, since version 3. Straight lines the person lines objects up against, in order: each `{ "orientation": "horizontal" \| "vertical", "position" }`, where `position` is the Y of a horizontal guide or the X of a vertical one. Left out when there are none. A reader skips an entry that is not one (another orientation, a `position` that is not a finite number) and keeps the rest; the reference implementation reads at most 200, each within 2 m of the origin. They are not an object's `guides`, which bend a fill |
| `hooping` | object | optional, since version 3. The design split over several hoopings: `field` (`{ "width", "height" }`, the hoop's sewing field), `positions` (one `{ "x", "y" }` for each hooping in the order they are sewn, the middle of the field, with `"turned": true` when the hoop is a quarter turn round so the field's width and height change places), `seam` (a length: how far the two pieces of an object cut by a field's edge overlap) and `marks` (`"cross"` or `"corner"`: the alignment marks sewn at each hooping). Absent means the design is one hooping. It changes nothing in the file's own stitches, which are the whole design: the editor makes the stitches of each hooping when it exports. A reader that cannot read it (no `field`, no positions) treats it as absent; the reference implementation accepts a field of 20 mm to 1 m a side, 1 to 24 positions and a seam of 0 to 6 mm |

Tracing images and ruler guides are never sewn. A `backdrop` with a
`placement` is shown there, at that size, so what is traced over it is the
size it will be sewn at. Without one (every file before version 3) the image
has no place in document coordinates: an editor shows it as it sees fit (the
reference implementation fits it in a 100 mm square round the origin, and asks
for its size before it digitizes from it). The `artwork` has no placement
member.

## Object members

On top-level objects only (nested objects belong to their top-level object).

| Member | Type | Meaning |
|---|---|---|
| `sourceDigest` | string | REQUIRED. The object's digest when the data was written |
| `id` | string | the editor's id for the object, when it could not be the object's `id` (not a valid OEF id, or used twice) |
| `outline` | string | the shape as drawn: SVG path data with absolute `M`, `L`, `C`, `Q`, `A` (elliptical arc, SVG's seven arguments) and `Z`, one subpath. For text and for a stitch object, the object's frame |
| `holes` | string[] | optional. The shape's holes as drawn, each one closed subpath written as `outline` is, in no required winding. Absent means no holes. Not written for text or a stitch object, and ignored there. A fill is not sewn inside a hole, and the object's outline stroke is sewn round each hole as well as round `outline` |
| `fill` | object | `type` (below) and `params`: the editor's parameters for it |
| `stroke` | object | `type` (below) and `params` |
| `underlay` | string[] | underlay kinds, in order (below) |
| `compensation` | object | `pull` (added to each side, as OEF's `compensation.absolute`) and `push` (shortening along the stitch direction, which OEF has no member for) |
| `direction` | object | `angle` (the fill direction, overriding the fill's own), `entry` and `exit` (points), `reverse` (sew the fill the other way) |
| `connection` | string | how the editor travels from this object to the next (below) |
| `guides` | number[][] | guide lines that bend the fill direction: each a flat list `[x0, y0, x1, y1, …]` |
| `finishing` | object | optional. Settings of the object that belong to neither its fill nor its stroke, as `params` are written: `underlayLength` and `underlayInset` (lengths: the underlay's stitch length, and how far it sits inside the edge), `tieIn` and `tieOut` (`true`/`false`: this object's own tie at its start and its end). Each member is optional; an absent one means the fabric's value (underlay) or the design's `sewing.ties` (ties). Absent means none is set. A reader keeps names it does not know |
| `group` | string | optional. The editor's group: top-level objects with the same value are selected and moved together. It is not an OEF `group` object and changes nothing that is sewn. A value only one object has means no group. Absent means the object is in no group |
| `stitches` | object | optional, on a `stitches` object only. Its presence says the object is stored stitches the editor keeps as they are (a block of an imported machine file), not a fill or stroke written as its stitches. One optional member, `source`: `file` (the file's name), `format` (lower case, no dot), `block` (which of the file's colour blocks, from 1), `blocks` (how many it had) and `colours` (`false` when the format stores no thread colours, so the object's thread is a placeholder). The stitches and where they are placed are the object's own `stitches` and `transform` ([SPEC §6.8](../SPEC.md#68-stitches), [§4.3](../SPEC.md#43-transforms)), not in the extension |
| `column` | object | optional, since version 3; not on text or a stitch object. The object is a satin column: `rails` (REQUIRED: two open paths, each written as `outline` is, the two sides of the column as drawn, running the same way) and `rungs` (optional: each `[x1, y1, x2, y2]`, a line from the first rail to the second that sets the stitch direction where it crosses; the column's two ends are not listed). `outline` is then the closed shape the two rails make. The column is sewn as one only while `fill.type` is `satin-column`; with another fill type the rails are kept and the object sews as its `outline`. A reader that cannot read the rails or rungs treats the object's data as not holding |
| `jumps` | integer[] | optional, since version 3; on an object whose `stroke.type` is `manual`. The points of `outline` (counted from 0) the needle is carried to without sewing, each from 1 to the last point, once, in rising order. Absent means every point is sewn to |
| `layout` | object | optional, since version 3. The editor's helper marks: `utility` (`"knockdown"` or `"basting"`: the object is a helper sewn under or round the design, not part of the design itself) and `keepAfter` (string[], at most 64: editor ids of objects that must be sewn before this one, a rule the editor's reordering commands keep). Each is optional; a value a reader does not know is dropped and the rest kept. Nothing that is sewn changes: the object is an ordinary one |
| `patch` | object | optional, since version 3. What the object is in a patch, an appliqué or a border: `role` (REQUIRED: `"placement"`, `"tackdown"`, `"background"`, `"edge"` or `"lettering"`), `method` (optional, how the patch is made: `"on-fabric"`, `"applique-precut"`, `"applique-cut"` or `"thread-only"`; absent on a border made on its own), `pin` (optional, on arc lettering: `{ "x", "y" }`, the centre of the circle the text is set on, which stays put when the text changes) and `hole` (optional, only ever `true`, on a `placement`, a `tackdown` or an `edge` sewn round a hole in a piece of appliqué fabric; written with no change of version, so a reader that does not know it drops it and keeps the part). A role a reader does not know means no `patch` (the object is an ordinary one); an unknown `method`, an unreadable `pin` or a `hole` that is not `true` is dropped alone. See [Patch parts](#patch-parts) |
| `thread` | string | a design thread id, for an object that names none itself (an empty group) |
| `text` | object | for a `lettering` object: `font` (`id`, the editor's id for the font, and `name`), `letterSpacing` (a length added to the font's letter spacing; the object's `layout.letterSpacing` is the same as a fraction of `size`), `centre` (the point the block is placed by: the middle of the box around its stitches, before it is turned by `layout.angle` about that point), `content` (only when the text as typed differs from the object's `text`, e.g. `\r\n` line breaks), and `layout` (only when not a straight line: `{ "kind": "arc", "side": "top" \| "bottom", "radius" }`, also written as the object's `layout.kind` `arc`; `{ "kind": "envelope", "shape": "archTop" \| "archBottom" \| "bulge" \| "pinch" \| "perspective", "amount" }` with `amount` 0.05-1; or `{ "kind": "monogram", "style": "classic" \| "straight", "centerScale" }` with `centerScale` 1-2. OEF has no member for an envelope or a monogram, so a reader without the extension sews those as a straight line), and the optional members under [Text extras](#text-extras) |

`params` are the editor's own parameter names and values: numbers, text and
`true`/`false`. Lengths among them are in document units. Version 1 writers
use `spacing`, `stitchLength`, `angle`, `offset` (a fraction, 0 to 1),
`gridSize`, `width`, `jitter` and `direction` (`outward` or `inward`); a reader
keeps names it does not know. The types added in version 3 bring more names
(`pattern`, `gradient`, `gradientMax`, `feather`, `featherAmount`,
`featherStyle`, `shortStitches`, `maxStitchLength`, `motif`, `size`,
`height`, `gap`, `gapX`, `gapY`, `rings`, `mode`, `style`, `side`, `shape`,
`passes`, `length`, `split`, `splitLength`, `shortStitching`, `triple`,
`slant`, `ridge`, `doubleUnderlay` and others). Every type's settings, with
their values, ranges and defaults, are listed in
[oef.editor settings](./oef.editor-settings.md), generated from the reference
implementation and informative, and the same rule holds: a reader keeps what
it does not know.

| Value | Members | Defined in version 1 | Added in version 3 |
|---|---|---|---|
| fill types | `fill.type`, `newObjects.fill` | `none`, `tatami`, `contour`, `spiral`, `stipple`, `cross-stitch` | `radial`, `motif`, `echo`, `auto-column` (a satin sewn from edge to edge of a narrow shape), `satin-column` (a satin between the two rails of `column`) |
| stroke types | `stroke.type`, `newObjects.stroke` | `none`, `running`, `bean`, `satin` | `double-run`, `zigzag`, `backstitch`, `stemstitch`, `chain`, `sashiko`, `e-stitch` (blanket stitch), `motif`, `cross-stitch-walk`, `candlewick`, `french-knot`, `manual` (a stitch from each point of `outline` to the next, where the person put them), `overlock` (a wide slanted satin with a ridge, the look of a merrowed patch edge) |
| underlay kinds | `underlay`, `newObjects.underlay` | `edge-run`, `zigzag`, `center-walk` | `perpendicular` (rows at right angles under a tatami fill), `auto` (the editor chooses from the fill, the size and the fabric) |
| connections | `connection`, `newObjects.connection` | `travel-direct` (run straight across), `travel-outline` (run along the outline), `trim` (cut and jump) | |

A reader that meets a type or kind it does not know does not guess: it opens
that object from its OEF members, as it does when the data does not hold
([When the data holds](#when-the-data-holds)). The reference implementation
does so.

### Text extras

Optional members of an object's `text`, each absent when the block does not use
it. A value that makes no sense (wrong type, out of range) is dropped and the
rest of the block is kept.

| Member | Type | Meaning |
|---|---|---|
| `outlineStitch` | `"satin"` or `"fill"` | how the letters of an outline font (TrueType, OpenType) are sewn. Absent: the editor chooses by the stroke width at the size. No effect on an embroidery font |
| `letters` | object[] | changes to single letters, at most one entry a letter, in order of `at`. `at` (REQUIRED, integer ≥ 0): the letter's place in the block's text, counted in UTF-16 code units. Optional: `dx`, `dy` (lengths: moved from where the layout put it, in the block's frame before the block is turned; within ±200 mm), `rotation` (degrees clockwise about the letter's own centre, above -180 up to 180), `scale` (0.5 to 2 about its centre; 1 is as set), `kern` (a length added to the gap after this letter, moving every later letter on its line; within ±50 mm), `thread` (a thread record: `color` as `#rrggbb`, optional `description`, `catalogNumber`, `brand`). An absent member means no change of that kind; an absent or empty list, no changes. The object's stitches already have them applied. They are not written as the OEF object's `letters` |
| `names` | string[] | marks the block as a name: the editor can sew the design once for each entry, with it in place of the block's text. The list may be empty (the block is marked, no names yet); at most 500 entries of 100 characters. Absent: the block is ordinary text. It changes nothing in the design's own stitches, which are sewn with the block's `text` |

A reader that does not know these sews the lettering from the object's cached
stitches as any reader does. One that re-sews the lettering from its font
without them loses the single-letter changes. For an outline font it cannot
re-sew at all without the font: the object's `font.digest` is the digest of
the TrueType or OpenType file the person loaded, which is not an OEF font and
is never in the package.

### Patch parts

A patch, an appliqué or a border is made of ordinary objects; `patch` says what
each is for. A `placement` line shows where fabric goes, a `tackdown` holds it,
a `background` covers it, an `edge` finishes it, and `lettering` is text set
on the patch. The editor sews a placement, a tack-down, a background and an
edge **on their own, where they sit in the order**, where it otherwise sews
the shapes of one thread together; `objects` and the design's stitches are
already in that order. Where the machine must stop between two parts (to lay
fabric, to trim it) the writer gives them different threads, so the stop is
an ordinary thread change: no `stop` command and no OEF `applique` object is
written. A reader that ignores `patch` therefore sews the same stitches with
the same stops; it only cannot say what each stop is for.

A piece of appliqué fabric can have holes in it (a ring, a letter O). Each
hole has a `placement`, a `tackdown` and an `edge` of its own, marked
`"hole": true`: the fabric lies outside such a line, not inside it. They are
parts of the shape the hole is in, sewn with that shape's own part of the same
role and in the same thread (every placement, then every tack-down, then the
holes' edges, then the outer edge), so a hole adds no stop. A reader that
drops `hole` still sews them so; it should not take the edge of a hole for a
patch of its own.

### The generic content a writer makes

So that the data and the object describe the same thing, a writer makes the
object from the same settings:

| Editor object | OEF object |
|---|---|
| a fill (`tatami`, `contour`, `spiral`, `stipple`) | `fill` with that `params.pattern`, `shape` from `outline` |
| a `cross-stitch`, `radial`, `motif`, `echo` or `auto-column` fill | `stitches`: OEF has no such pattern the writer uses, so the stitches are the generic content |
| a `satin-column` fill with `column` | `satin` with `rails` and, when the column has rungs, `rungs` with the column's two ends first and last ([SPEC §6.4](../SPEC.md#64-satin)); `params.spacing`, `params.split.maxLength` when long stitches are split, `params.shortStitching` `false` when it is off; underlay and compensation as for a fill |
| a `running` or `bean` stroke | `run` with that `params.style` |
| a `satin` stroke | `satin` with `centerline` and `width` |
| a `zigzag` stroke | `satin` with `centerline`, `width` and its open `params.spacing` |
| a `manual` stroke, no fill, no `jumps`, not sewn triple | `run` with `params.style` `manual`, its `path` straight lines through the points ([SPEC §6.3](../SPEC.md#63-run)) |
| a `manual` stroke with `jumps` or sewn triple (`stroke.params.triple`) | `stitches`: a manual run can say neither |
| any other stroke added in version 3, `overlock` included | `stitches`: the stitches of the stroke alone |
| a fill and a stroke | `group` of the two, the fill first. A column with an outline is the group of its `satin` and the outline along the column's edge |
| neither | an empty `group`, so the object keeps its place |
| text | `lettering`, `font.digest` the digest of the font file it was sewn from |
| a stitch object | `stitches` with the stored program, and `transform` when it is not the identity |

Written since version 3:

- **Holes.** A `fill` object's `shape` is the outline and then each hole as
  further closed sub-paths; with the default fill rule (even-odd) they are
  holes ([SPEC §6.5](../SPEC.md#65-fill)). The stroke of an object with holes
  is still one `run` or `satin` along `outline` only: the strokes round the
  holes are in the object's cached stitches and are described only by `holes`.
- **Underlay.** `perpendicular` is written as OEF's `tatami` underlay, and only
  under a tatami fill (elsewhere it is not sewn, so not written). `auto` is
  written as `edge`, which is in every stack the editor picks for it. An
  underlay carries `inset` and `stitchLength` when `finishing` sets them (the
  `edge` written for `auto` does not).
- **Ties.** An object whose `finishing` sets `tieIn` or `tieOut` has both
  `tieIn` and `tieOut` written: `lock` where it ties, `none` where it does not.
  Other objects follow `sewing.ties` as before.
- **Remove overlap.** With `sewing.removeOverlap` on, the design's stitches
  leave out what later fills cover; each object's own cache is the whole
  object. A reader that sews object by object from the caches sews more
  stitches than the design's program has, in the same places.
- **Stitch objects.** A program the editor opened that changes thread is
  written back as one `stitches` object for each thread.
- **Columns.** The `satin`'s `rungs` begin and end with the column's two
  ends, which `column.rungs` does not list; a column without rungs is written
  with no `rungs` member at all.
- **Helpers and patch parts** are ordinary objects of the kinds above, in
  the place they are sewn.

A version 3 reader also opens these from the generic content alone, when the
data does not hold or another program wrote the file: a `satin` with two
`rails` that is a whole top-level object opens as a column (its first and
last rungs taken as its ends when they lie there, its second rail turned to
run with the first), and a `run` with `params.style` `manual` as manual
stitches, a curve as its flattened points. A rails satin that is the stroke
of a group with a fill is not opened by the reference implementation, which
says so.

An elliptical arc in `outline` is written into OEF path data as the straight
line the version 1 writer sews it as. Underlay kinds map to OEF's `edge`,
`zigzag` and `center`; `pull` to `compensation.absolute`; `entry` and `exit` to
the object's own; a `trim` connection to `trimAfter`.

## Thread members

| Member | Type | Meaning |
|---|---|---|
| `sourceDigest` | string | REQUIRED. `sha256:` + hex of the JCS form ([SPEC §4.8](../SPEC.md#48-digests)), with `null` members removed, of the thread without its `extensions` member, when the data was written |
| `record` | object | the thread as the user entered it: `color` (required), and the editor's own members (`name`, `catalogNumber`, `brand`, `line`, `weight` as text, e.g. `"40wt"`, `description`, …), each text, a number or `true`/`false` |

## When the data holds

A reader uses an object's data only when **all** of these are true:

1. the design member is present, its `version` is one the reader knows, and
   its `unitsPerMm` equals the document's;
2. the object's `sourceDigest` equals the object's digest now.

Otherwise the reader opens the object from its OEF members, and an editor that
writes the design again writes new data for it. `name` and `locked` are not
part of a digest: a reader takes them from the object whether or not the data
holds. The object's thread comes from the design's `threads`, so a colour
changed by another program is kept.

A thread's data holds when the design member does (rule 1) and its
`sourceDigest` equals the thread's digest as defined above; otherwise the
reader uses the OEF thread.

The design member is not bound: it is the editor's state, not a description of
the generic content. An editor that rewrites the design and does not understand
the extension keeps it ([SPEC §7.3](../SPEC.md#73-rules)); stale object data is
never used, because its digest no longer matches.

## Versioning

`version` is `3`. A change that an older reader would misread gets a new
version; a reader that does not know the version ignores the extension and
opens the design from its generic content. Members a reader does not know are
ignored.

- **Version 3** (2026-12-21): everything marked "since version 3" or "added in
  version 3" above. On objects: `holes`, `finishing`, `group`, `stitches`,
  `column`, `jumps`, `layout` and `patch`. In `text`: `outlineStitch`,
  `letters` and `names`. On the design: `sewing.overlapMargin`,
  `backdrop.placement`, `rulerGuides` and `hooping`. And the fill types,
  stroke types and underlay kinds in the third column of the table. All are
  optional and nothing a version 2 file has changed meaning, so a version 3
  reader reads version 1 and 2 data as before, with no upgrade step. The
  number was raised because an older reader would lose them without saying
  so: reading past `holes` fills a hole in, reading past `stitches` loses a
  stitch object's stitches, and writing the design again drops the rest. A
  reader made for version 2 now sees a version it does not know, ignores the
  extension and opens the design from its generic content, which sews the
  same (in the reference implementation: read from the code of the version 2
  reader, which reports "This file was saved by a newer editor"; not tried
  with an older build). The reference implementation wrote some of these
  members under version 2 in development builds of 2026-12-21, before the
  number was raised, and reads them whichever of versions 1 to 3 the data
  states; a reader should still treat an object whose data names a type or
  kind it does not know as not holding.
- **Version 2** (2026-11-09): an object's fill and its `running` or `bean`
  stroke each sew at their own `stitchLength`. In version 1 they sewed at one
  length: the fill's `stitchLength` when it had one, else the stroke's (also
  with fill `none`, where it paced the travel into the object). A version 2
  reader opening version 1 data writes that length into both params, so the
  design sews as it did. Nothing else changed: the members, values and
  generic content are as in version 1.

## Stability

Experimental. Members may be added in later versions; `version` changes when a
member's meaning does. Programs must not rely on the extension to sew.
