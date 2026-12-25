# Extension `oef.editor`

| | |
|---|---|
| Namespace | `oef.editor` |
| Owner | published with this specification |
| Status | experimental, version 7 |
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
- since version 5, `font.json` → `extensions["oef.editor"]`, each object of
  its glyphs and its threads, in a font drawn as shapes
  ([Fonts being drawn](#fonts-being-drawn)).
- tracing images as parts under `assets/` (role `asset`,
  [SPEC §2.3](../SPEC.md#23-parts)).

Lengths are in document units ([SPEC §4.1](../SPEC.md#41-units)), points are
`[x, y]` ([SPEC §4.7](../SPEC.md#47-points-and-boxes)) and angles are in
degrees ([SPEC §4.2](../SPEC.md#42-coordinates-and-angles)), as in the rest of
the document.

## Design members

| Member | Type | Meaning |
|---|---|---|
| `version` | integer | `7` (`4` until 2026-12-24, `3` from 2026-12-21, `2` from 2026-11-09, `1` before). See [Versioning](#versioning) |
| `unitsPerMm` | number | the document's `unitsPerMm` when the data was written. The data, and every object's and thread's, holds only while the document's is the same |
| `layerOrder` | string[] | object ids in the editor's layer order, when it is not the order of `objects` (the sewing order: an editor may group colours or plan the route). Ids no object has are ignored; objects it leaves out keep their sewing order, after the ones it lists |
| `newObjects` | object | what the editor gives a new object: `thread` (a thread record, below), `fill` and `stroke` (types, below), `underlay` (kinds, below), `compensation` (`pull`, `push`), `connection` (below) |
| `sewing` | object | the editor's sewing switches: `ties` (tie in and out at each object; the objects' `tieIn` and `tieOut` say the same, unless an object sets its own in `finishing`), `planOrder` (the editor reorders objects to shorten travel; `objects` and the design's stitches are in the order it chose), `removeOverlap` (boolean: the part of a fill that a fill sewn later covers is left out of the design's stitches; the objects, their shapes and their own caches are whole), `overlapMargin` (optional length: how much of the covered part is still sewn under the cover's edge when `removeOverlap` is on; absent means 1 mm), `overlapScope` (optional string, with `removeOverlap` on: `all` when it leaves out the stitches of every kind of object that denser stitching sewn later hides, or `fills`; absent means `fills`, only fills under fills), and `fabric` (optional string: the fabric the editor sewed the design for, which gives the stitch values an object doesn't set itself; absent means the editor's baseline. The objects' own stitches already have it applied) |
| `backdrop` | object | a raster image to trace over: `part` (its path under `assets/`, absent when there is none), `opacity` (0 to 1) and, since version 3, the optional `placement`: `{ "x", "y", "width" }`, the point the middle of the image is at and the image's width (a length, more than 0; the reference implementation keeps it between 5 mm and 1 m); its height follows from the image's shape. Absent, or not three finite numbers: the image has no stated size (below) |
| `artwork` | object | vector artwork (SVG) the design was traced from: `part` and `opacity`, as for `backdrop` |

| `rulerGuides` | object[] | optional, since version 3. Straight lines the person lines objects up against, in order: each `{ "orientation": "horizontal" \| "vertical", "position" }`, where `position` is the Y of a horizontal guide or the X of a vertical one. Left out when there are none. A reader skips an entry that is not one (another orientation, a `position` that is not a finite number) and keeps the rest; the reference implementation reads at most 200, each within 2 m of the origin. They are not an object's `guides`, which bend a fill |
| `garmentColor` | string | optional, since version 7. The color of what the design is sewn on, as `#rrggbb`: an editor shows it behind the stitches and warns of thread that would not show on it. Nothing sewn depends on it. Absent: none was chosen. A value of another form is ignored |
| `job` | object | optional; added 2026-12-24 with no change of version, so a reader that does not know it drops it. What a person wrote of the job, for a printed worksheet: `customer`, `garment`, `placement` and `notes`, each an optional string (`notes` may hold line breaks). Left out when none is filled in. It may name a person: a tool that publishes a design should leave it out. The reference implementation reads at most 120 characters of the first three and 2,000 of `notes`, and skips a value that is not a string |
| `notes` | object[] | optional; added 2026-12-24 with no change of version, so a reader that does not know it drops it. What a person saw when the design was sewn, each at its place, in the order they were made. Each has `id` (a string, unique in the list), `kind` (`thread-break`, `gap`, `pucker`, `sinking`, `outline-off`, `letter-closed`, `loop`, `needle-break` or `other`; a reader takes one it does not know as `other`), `text` (may be empty and may hold line breaks), `x` and `y` (where on the design) and `made` (a date, `YYYY-MM-DD`). Optional: `object` (`{ "id", "name" }`, the editor's own id and name of the object it is about, which may no longer be in the design), `stitch` (the needle drop it was noted at, from 1, as the design was sewn that day), `photo` (the path of a JPEG, PNG or WebP part under `assets/notes/`) and `fixed` (`{ "change", "on" }`: what was changed for it, and the date). Notes are never sewn. An editor that moves an object moves its notes. They may show a person or a place: a tool that publishes a design should leave them and their parts out. The reference implementation reads at most 200 notes of 1,000 characters, 40 photos of about 500 KB, and skips an entry with no `id`, `x` or `y` |
| `hooping` | object | optional, since version 3. The design split over several hoopings: `field` (`{ "width", "height" }`, the hoop's sewing field), `positions` (one `{ "x", "y" }` for each hooping in the order they are sewn, the middle of the field, with `"turned": true` when the hoop is a quarter turn round so the field's width and height change places), `seam` (a length: how far the two pieces of an object cut by a field's edge overlap) and `marks` (`"cross"` or `"corner"`: the alignment marks sewn at each hooping). Absent means the design is one hooping. It changes nothing in the file's own stitches, which are the whole design: the editor makes the stitches of each hooping when it exports. A reader that cannot read it (no `field`, no positions) treats it as absent; the reference implementation accepts a field of 20 mm to 1 m a side, 1 to 24 positions and a seam of 0 to 6 mm |
| `functions` | object | optional since version 7. The editor’s commands before resolving travel for the portable program. `blocks` lists thread IDs in sewing order including repeats. `steps` is a flat integer array in groups of four (number of preceding needle drops including sequins, command, absolute x, absolute y in tenths of a millimeter). Commands are 1 jump, 2 trim, 3 stop, 4 end, 5 color change, 6 needle set, 8 sequin mode, 9 slow, 10 fast, 16 sequence break, 17 color break, 18 frame eject and 19 set change sequence. Each 5 or 17 advances one block. Insert the groups in order between the program’s drops, ending with 4 after its last drop. `digest` is the canonical JSON digest of `[program.ops, steps, blocks]`. Ignore stale or inconsistent data. The portable program itself uses `stop` for a pause with the same thread |
| `sewn` | integer[] | optional; added 2026-12-24 with no change of version, so a reader that does not know it drops it. Which object sewed each part of the design's stitches ([SPEC §5](../SPEC.md#5-stitch-programs)), as pairs in the order they are sewn: the object's index in `objects`, then how many of the program's needle drops in a row are its. The editor uses it to change the stitches of one object and leave the others as they were saved. It holds only while the program does (its `sourceDigest`). Absent, or not adding up to the program's drops: the editor finds the objects by their own stitches |

Tracing images and ruler guides are never sewn. A `backdrop` with a
`placement` is shown there, at that size, so what is traced over it is the
size it will be sewn at. Without one (every file before version 3) the image
has no place in document coordinates: an editor shows it as it sees fit (the
reference implementation fits it in a 100 mm square round the origin, and asks
for its size before it digitizes from it). The `artwork` has no placement
member.

## Fonts being drawn

A design may be one character of a font somebody is drawing. The document
data then has `version` `5` and a `font` member: the font's own settings
(`family`, `style`, `capHeight`, `xHeight`, `ascender`, `descender`,
`sideSpace`, spacing, the heights it is meant for, and `author`, `license` and
`description` where they were stated), `current` (the character the design's
objects are), optionally `stem`, `overshoot` and `slant` (the width of upright strokes,
how far round letters pass their lines and how far letters lean to the right, in
degrees, which letters are checked against), `joined` (`true` when the letters
join),
`glyphs` (each `{ "char", "advance"?, "ownLeft"?, "regions" }`, the other
characters' objects in the editor's own form; `ownLeft` `true` when the space
left of a letter copied from another was set in the copy, and no longer follows;
`entry` and `exit`, `{ "x", "y" }` or `"none"`, where its maker set where the
letter before arrives and the next is left for), `kerning`, optionally
`kerningGroups` (`first` and `second`: strings of characters that take a pair's
value together as its first and as its second letter) and `sample`. The
design's objects are the current character, in the glyph frame of
[SPEC §9.4](../SPEC.md#94-glyphs).

In a `.oef` of kind `object` the same namespace holds what the font has no
member for. On `font.json`: `version`, `unitsPerMm`, `design` (the switches of
`sewing`, above) and `font` with `sideSpace` (the space after a letter whose
advance follows its drawing), `automatic` (the ids of the glyphs whose advance
is not stated by the maker: it follows the letter they were copied from, or the
drawing) and `sample` (`text`, `heights`), and optionally `ownLeft` (the ids of
the glyphs marked so above), `joints` (by glyph id, the `entry` and `exit` the
maker set, as above; the glyphs' own members have those found on the drawing
too), `stem`, `overshoot`, `slant`, `cleanFrom`
(the least height the letters were measured to sew cleanly at), and
`kerningGroups` with the `kerning` pairs they were applied to: the font's own
`kerning.pairs` has every pair that makes. On each object of a glyph and on each thread: as
on a design's. A reader that ignores all of it sews the font from its glyphs'
objects.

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
| `satinSpacing` | string | optional, written with a `satin` or `zigzag` stroke. `"rail"`: the `params.spacing` of the object's `satin` along a `centerline` is the distance along a rail, as [SPEC §6.4](../SPEC.md#64-satin) says. Absent with such a stroke, and no `inheritedSpacing` either: the file is from before the member (added with no change of version), and that number is the step from one edge to the other, half the distance. The `spacing` in `stroke.params` is that step in both |
| `inheritedSpacing` | number | optional, a length; written with a `satin` stroke whose `params` have no `spacing`. The `params.spacing` the writer gave the object's `satin` for it: the density of the design's fabric (`sewing.fabric`) when it was written. On an object another program changed, a `params.spacing` still equal to it was not set by anyone, and the stroke goes on following the fabric; any other value was set there. Not compared with the fabric the file names now, which may have been changed too. Absent: a `params.spacing` is a set one |
| `underlay` | string[] | underlay kinds, in order (below) |
| `compensation` | object | `pull` (added to each side, as OEF's `compensation.absolute`) and `push` (shortening along the stitch direction, which OEF has no member for) |
| `direction` | object | `angle` (the fill direction, overriding the fill's own), `entry` and `exit` (points), `reverse` (sew the fill the other way) |
| `connection` | string | how the editor travels from this object to the next (below) |
| `fill.params.motif`, `stroke.params.motif` | string | built-in id, or since version 7 `drawn:` followed by a JSON object with `id` (user- prefix), `name`, `width`, `height`, and `points` (3–256 objects with x and y in editor units). The continuous path starts at (0, 0) and ends at (width, 0). With `apart`: true (optional) the copies are separate: nothing is sewn between them, and the path may start and end anywhere in its box. The copy is independent of any library. |
| `blend` | object | optional since version 7, for tatami. `thread` is a second thread record (as in `newObjects.thread`), `position` (0–100) and `softness` (1–100) are the midpoint and width in percent across the scan lines. Boolean `reverse` exchanges the ends. Pass one takes the underlay, pass two the outline. Rows are partitioned on a constant grid, overriding a density gradient. |
| `outlineThread` | object | optional since version 7, on an object with a fill and a stroke. A thread record (as in `newObjects.thread`): the stroke's own thread, sewn after the fill. The object's OEF stroke names the same thread. Absent means the stroke follows the fill: the object's thread, or the second of a `blend`. |
| `carving` | integer[] | optional since version 7. Zero-based indices in `guides` of strokes that mark needle drops on tatami and satin shape fills. Exclude those strokes when deriving row direction. Coordinates move with the object. |
| `guides` | number[][] | guide lines that bend the fill direction: each a flat list `[x0, y0, x1, y1, …]` |
| `finishing` | object | optional. Settings of the object that belong to neither its fill nor its stroke, as `params` are written: `underlayLength`, `underlayInset` and `underlaySpacing` (stitch length, clearance from the edge and pitch of perpendicular rows, in tenths of a millimetre), `tieIn` and `tieOut` (`true`/`false`: this object's own tie at its start and its end). Each member is optional; an absent one means the underlay default (8.5 for `underlaySpacing`) or the design's `sewing.ties` (ties). Absent means none is set. A reader keeps names it does not know |
| `group` | string | optional. The editor's group: top-level objects with the same value are selected and moved together. It is not an OEF `group` object and changes nothing that is sewn. A value only one object has means no group. Absent means the object is in no group |
| `stitches` | object | optional, on a `stitches` object only. Its presence says the object is stored stitches the editor keeps as they are (a block of an imported machine file), not a fill or stroke written as its stitches. Optional members include [photo data](#photo-stitch) and `source`: `file` (the file's name), `format` (lower case, no dot), `block` (which of the file's colour blocks, from 1), `blocks` (how many it had), `colours` (`false` when the format stores no thread colours, so the object's thread is a placeholder), and optionally `insertion` (string: the same on the blocks that came in together, another each time a file is put in or copied). The stitches and where they are placed are the object's own `stitches` and `transform` ([SPEC §6.8](../SPEC.md#68-stitches), [§4.3](../SPEC.md#43-transforms)), not in the extension |
| `column` | object | optional, since version 3; not on text or a stitch object. The object is a satin column: `rails` (REQUIRED: two open paths, each written as `outline` is, the two sides of the column as drawn, running the same way) and `rungs` (optional: each `[x1, y1, x2, y2]`, a line from the first rail to the second that sets the stitch direction where it crosses; the column's two ends are not listed). Optionally `ends`, when an end was shaped: `first` and `last` (`level`, `round` or `point`; absent for a square end), and the `rails` and `rungs` the column had with square ends. The shape is already in `column.rails`, so a reader may ignore `ends`; it is only the way back. `outline` is then the closed shape the two rails make. The column is sewn as one only while `fill.type` is `satin-column`; with another fill type the rails are kept and the object sews as its `outline`. A reader that cannot read the rails or rungs treats the object's data as not holding |
| `jumps` | integer[] | optional, since version 3; on an object whose `stroke.type` is `manual`. The points of `outline` (counted from 0) the needle is carried to without sewing, each from 1 to the last point, once, in rising order. Absent means every point is sewn to |
| `fromLetter` | object | optional, since version 5, on an object of a font: the shape of another letter it was copied from and follows. `char` and `id` name the letter and the object in it, `at` the top left corner of that object when the two were last alike, `shape` its coordinates from there and `set` a digest of its settings, by which an editor tells whether either was changed since. No effect on sewing: the object itself is up to date |
| `layout` | object | optional, since version 3. `utility` marks a helper (`"knockdown"`, `"basting"` or `"foundation"`). `keepAfter` lists up to 64 editor ids of objects which must sew earlier. `joinId` is a nonempty string naming one connected path of thin lines. `groupPath` is an ordered array of 1–12 nonblank section names of up to 60 characters each, without slashes. `keepWhole` (`true`) keeps the object out of `sewing.removeOverlap`: nothing of it is left out, and it hides nothing. Since version 7, `baselineOnly` and `monogramFrame`: see [Text along a line](#text-along-a-line) and [Monogram frames](#monogram-frames). Since version 7, `opening` (`{ "kind": "eyelet" \| "buttonhole", "part": "mark" \| "edge" }`) says the object is the line an opening is cut by or its sewn edge; the parts of one row share a `groupId`, and the object sews the same without it. Each `groupPath` prefix selects a named section independently of movement groups and sewing order. Ignore unrecognized fields individually. The saved stitch program includes the actual helpers and walks. |
| `tartan` | object | optional, since version 7; on a `tartan` fill. `stripes` (REQUIRED, 1 to 16): each a `width` (a length, 5 to 500) and an optional `thread` (a thread record, as in `newObjects.thread`); one with no `thread` is the ground, in the object's own thread. `across` (optional): other stripes for the other way. `mirror` (optional, `true`): the stripes between the first and the last come again in reverse. Absent: the editor's own first pattern. The object's stitches name the thread of each part |
| `patch` | object | optional, since version 3. What the object is in a patch, an appliqué or a border: `role` (REQUIRED: `"placement"`, `"tackdown"`, `"background"`, `"edge"` or `"lettering"`), `method` (optional, how the patch is made: `"on-fabric"`, `"applique-precut"`, `"applique-cut"` or `"thread-only"`; absent on a border made on its own), `pin` (optional, on arc lettering: `{ "x", "y" }`, the centre of the circle the text is set on, which stays put when the text changes) and `hole` (optional, only ever `true`, on a `placement`, a `tackdown` or an `edge` sewn round a hole in a piece of appliqué fabric; written with no change of version, so a reader that does not know it drops it and keeps the part). A role a reader does not know means no `patch` (the object is an ordinary one); an unknown `method`, an unreadable `pin` or a `hole` that is not `true` is dropped alone. See [Patch parts](#patch-parts) |
| `thread` | string | a design thread id, for an object that names none itself (an empty group) |
| `text` | object | for a `lettering` object: `font` (`id`, the editor's id for the font, and `name`), `letterSpacing` (a length added to the font's letter spacing; the object's `layout.letterSpacing` is the same as a fraction of `size`), `centre` (the point the block is placed by: the middle of the box around its stitches, before it is turned by `layout.angle` about that point), `content` (only when the text as typed differs from the object's `text`, e.g. `\r\n` line breaks), and `layout` (only when not a straight line: `{ "kind": "arc", "side": "top" \| "bottom", "radius" }`, also written as the object's `layout.kind` `arc`; `{ "kind": "envelope", "shape": "archTop" \| "archBottom" \| "bulge" \| "pinch" \| "perspective", "amount" }` with `amount` 0.05-1; `{ "kind": "monogram", "style": "classic" \| "straight", "centerScale" }` with `centerScale` 1-2; since version 7 `{ "kind": "stacked" }`, upright letters one under another with a column for each line of the text; or since version 7 a [line to follow](#text-along-a-line). OEF has no member for an envelope, a stack or a monogram, so a reader without the extension sews those as a straight line), and the optional members under [Text extras](#text-extras) |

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
| fill types | `fill.type`, `newObjects.fill` | `none`, `tatami`, `contour`, `spiral`, `stipple`, `cross-stitch` | `radial`, `motif`, `echo`, `auto-column` (a satin sewn from edge to edge of a narrow shape), `satin-column` (a satin between the two rails of `column`); since version 7 `lace` (an open net sewn as one thread) and `tartan` (stripes of several threads both ways, in `tartan`) |
| stroke types | `stroke.type`, `newObjects.stroke` | `none`, `running`, `bean`, `satin` | `double-run`, `zigzag`, `backstitch`, `stemstitch`, `chain`, `sashiko`, `e-stitch` (blanket stitch), `motif`, `cross-stitch-walk`, `candlewick`, `french-knot`, `manual` (a stitch from each point of `outline` to the next, where the person put them), `overlock` (a wide slanted satin with a ridge, the look of a merrowed patch edge), `fringe` (long loops to one side of the line, held by a narrow satin), `buttonhole` (two narrow satins either side of the line, a bar at each end) |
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
| `names` | string[] | marks the block as a name: the editor can sew the design once for each entry, with it in place of the block's text. The list may be empty (the block is marked, no names yet); at most 500 entries of 100 characters. Since version 5 the lists of several blocks are the columns of one table: entry *n* of each belongs to the same garment, and an empty entry means the block is left out of that one (a player without a number). Empty entries at the end are not written. Absent: the block is ordinary text. It changes nothing in the design's own stitches, which are sewn with the block's `text` |
| `listLead` | boolean | optional, since version 7, `true` with `names`: the list is of this block's text, and the other blocks with `names` go with it (a title, a number). An editor shows its column first |
| `listCheck` | string | optional, since version 7, with `names`; at most 2000 characters. What the person has still to check in the list since it was read from a file, in words. Editors show it until the person says it is done |
| `maxWidth` | number | optional, since version 5; a length more than 0. The most the block may measure across, before it is turned: the editor sews wider text with narrower letters of the same height, as far as it holds to be sound, and may leave it too wide past that. It holds for each entry of `names` as well. Absent: no limit |
| `join` | number | optional, since version 7; 0 to 0.4. How far each letter is set into the next, as a share of the letters' height, so that a script's strokes meet at every size; capitals, digits and punctuation keep the font's own gap where a small letter does not follow. Absent: the font's own, which for a font that does not say is 0 |
| `slant` | number | optional, since version 7; -30 to 30, not 0. How far the letters lean from upright, in degrees, to the right above 0: their outlines are slanted about half the height of the capitals and sewn again, and they are spaced as they stood upright. An editor that can't sew the font's letters again leaves them upright. Absent: upright |
| `letterOrder` | `"center-out"` | optional, since version 5. The letter nearest the middle of each line is sewn first, then those on its right going outward, then those on its left. Absent: left to right |
| `lineOrder` | `"bottom-up"` | optional, since version 5. The last line is sewn first. Absent: the first line first |
| `capitals` | number | optional, since version 5. How tall the font's capital letters sew, as a share of `size` (0.05 to 20): what an editor shows as the letter height, and keeps when another font takes this one's place, where the font is not at hand. Written for a font of the person's own. Absent in files written before 2026-12-24: the height of the letters is then not known from the file |
| `saved` | object | optional, since version 5. Written when the text was changed where its font was not at hand, so the object has no `stitches`: the letters it had before the change, for the editor to show and go back to. `digest` (of the font file they were sewn from), `family` (optional), `set` (a string: what the letters were set to, in the editor's own form), `origin` (`x`, `y`), `arcRadius` (optional), `capitals` (optional, as above), `threads` (a thread record for each id in `ops`, `null` for the object's own) and `ops` (as a stitch program's, centered on the block and not turned, in tenths of a millimeter). They are not the object's stitches: a reader MUST NOT sew them as what the text says |

A reader that does not know these sews the lettering from the object's cached
stitches as any reader does. One that re-sews the lettering from its font
without them loses the single-letter changes. For an outline font it cannot
re-sew at all without the font: the object's `font.digest` is the digest of
the TrueType or OpenType file the person loaded, which is not an OEF font and
is never in the package.

### Text along a line

Since version 7. `text.layout` of a block whose letters follow a line:

| Member | Type | Meaning |
|---|---|---|
| `kind` | `"path"` | REQUIRED |
| `line` | string | REQUIRED. The line, written as `outline` is, in the block's own frame: turned by the object's `layout.angle` about 0,0 and then moved by `centre` it is where the letters are. `centre` places the line here, and is not the middle of the stitches |
| `at` | number | where on the line the text's alignment point is, 0 its start and 1 its end |
| `side` | `"above"` or `"below"` | as they are read, the letters stand on the line or hang under it by their tops |
| `offset` | number | a length: how far off the line the letters are, on their side of it; negative is across it |
| `reverse` | `true` | optional. The line is read from its end to its start; `at` is still counted from its start |
| `follows` | string | optional. The editor id of the object the line is the outline of: an editor changes the one with the other. Absent, or naming no object: the line is the block's own |

The object's own `layout` has `kind` `path`, the line in the direction it is
read as `path`, and the point at `at` as `origin`. OEF has no member for the
side or the offset: a reader without the extension that sews the lettering
again stands it on the line.

`layout.baselineOnly` on another object marks a line that lettering follows and
that is not sewn: its `fill.type` and `stroke.type` are `none`, and
`baselineOnly` has the `fillType` and `strokeType` it gets back when it is to be
sewn. `made` (`true`, optional) says it was made for a text, so an editor may
drop it when no text follows it any more.

### Monogram frames

Since version 7. `layout.monogramFrame` marks an object as a piece of the frame
round a monogram. An editor resizes the pieces when the initials change;
nothing else about them is special.

| Member | Type | Meaning |
|---|---|---|
| `of` | string | the editor id of the lettering the frame is round |
| `kind` | string | `"circle"`, `"scallop"`, `"diamond"`, `"shield"`, `"wreath"` or `"bar"` |
| `part` | string | which piece of the frame it is |
| `size` | number | a length: how large the piece is drawn now |
| `gap` | number | a length: the room between the initials' stitches and the frame |
| `out` | number | a length: what this piece keeps beyond `gap`, such as half its satin's width |
| `drop` | number | a length: how far under the middle of the initials the piece is drawn round (a `bar`) |
| `hold` | `true` | optional. The frame keeps its size when the initials change |

A mark that cannot be read is dropped and the object is an ordinary one.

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
| a `satin` stroke | `satin` with `centerline`, `width` and `params.spacing`: twice the stroke's own (`satinSpacing`), or twice the fabric's when `stroke.params` has none |
| a `zigzag` stroke | `satin` with `centerline`, `width` and its open `params.spacing`, twice the stroke's own as well |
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
  `edge` written for `auto` does not). A `tatami` underlay carries `spacing` if
  `finishing.underlaySpacing` is set.
- **Ties.** An object whose `finishing` sets `tieIn` or `tieOut` has both
  `tieIn` and `tieOut` written: `lock` where it ties, `none` where it does not.
  Other objects follow `sewing.ties` as before.
- **Remove overlap.** With `sewing.removeOverlap` on, the design's stitches
  leave out what later fills cover, or with `overlapScope` at `all` what any later
  dense stitching covers; each object's own cache is the whole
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

## Photo stitch

Since version 7, an optional `stitches.photoLayer` (integer 1–15) numbers the
original passes of one photograph within a group. The first pass optionally
carries `stitches.photo`, an object with `layers` (pass count, 1–15), integer
`width` and `height` (1–768 pixels), `rgba` (base64 of exactly width × height × 4
bytes, straight RGBA8, rows from top to bottom, left to right, before cropping)
and `settings`. Treat the raster as private, including excluded areas.
A single pass needs no group. Missing or invalid metadata can be ignored.
Only explicit regeneration uses this data. The ordinary stitch programs,
threads, order and transforms determine what the design sews.

Settings are `color` and `dark` (booleans, colour passes and dark fabric),
`threads` (integer 4–15, maximum colours), `width` (10–250 mm after crop),
`angle` (−90 to 90 degrees clockwise), `spacing` (1–3, row pitch in mm for
one thread or factor times 0.265 mm in colour), `detail` (0–100),
`brightness` and `contrast` (−100 to 100), `left`, `right`, `top` and `bottom`
(0–90 percent removed at each edge, opposing sums below 100),
`background` (empty string or #rrggbb to omit) and `tolerance` (0–255,
Euclidean RGB distance). Numeric settings may be fractional unless marked integer.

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

`version` is `7`. A change that an older reader would misread gets a new
version; a reader that does not know the version ignores the extension and
opens the design from its generic content. Members a reader does not know are
ignored.

- **Version 7** (2026-12-24): connecting thread, hidden stitches, the axes of a
  satin fill, short stitches inside a bend, and the travel and locks of lettering
  sew by new rules. An object that keeps the earlier ones has `connectors`,
  `overlap`, `satinAxis`, `inner`, on an open overlock edge `corners`, on an open satin or zigzag line
  `chord`, or on a tatami fill with guide lines `guides` in `olderSewing`; lettering has
  `text.olderLetters: true`. A thread's `record.weight` now sets the spacing an
  object does not state, against 40 wt: an object that is still sewn as if its
  thread were 40 wt has `weight` in `olderSewing`. A reader marks the objects of
  an older file with them, the last only where the thread states another weight.
  Added without changing what was there: `garmentColor` and `sewn` on the design.
  Added with it, all optional: `slant`, `listLead` and `listCheck` in `text`, `outlineThread`, `tartan`, `layout.opening`, the fills `lace` and `tartan`,
  and the strokes `fringe` and `buttonhole`.
- **Version 6** (2026-12-24): satin border seams, locks, feathered underlay, short
  steps and the joins of lettering sew by new rules. An object that keeps the
  earlier ones has `seam`, `locks`, `feather` or `short` in `olderSewing`;
  lettering has `text.olderJoins: true`.
- **Version 5** (2026-12-24): [fonts being drawn](#fonts-being-drawn); and in
  `text`, `maxWidth`, `letterOrder`, `lineOrder`, `capitals`, `saved` and empty entries in `names`.
  All are optional and nothing a version 4 file has changed meaning, so there is
  no upgrade step. A reader made for version 4 would keep one character of a
  font, and would drop the empty entries, which gives every later player
  another's number.
- **Version 4** (2026-12-24): pull compensation is a length a side, and absent
  when the object takes it from the fabric; the `auto` underlay is the editor's
  own choice; long satin stitches are split unless `split` is `false`. An
  object's optional `olderSewing` names what it still sews as an earlier version
  did: `pull`, `underlay`, `split`, `travel`, `line`. A reader marks the objects
  of an older file with it.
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

### Specialty decoration guides (editor version 7)

An optional object member `decoration` replaces ordinary sewing while present.
The editor keeps the original outline, holes, fill and stroke settings for editing.
All lengths in this member are millimeters,
independent of document units. Absent means ordinary sewing, as in older files.

- `kind` is `sequin`, `rhinestone` or `chenille`. `placement` is `run`
  along the path or `fill` inside the closed outline excluding holes. For
  sequins and stones, `single` centers one in the guide's bounding box.
- For sequins, `size` is diameter (2–12), `spacing` center pitch (at least
  diameter + 0.5, at most 100), `shape` one of `round`, `hexagon`, `diamond`,
  and `fixing` one of `bar`, `star`, `cross`. Generic content is a stitches
  object with sequin operations and fixing stitches when placements exist.
- For sequins and stones, optional `color` is the pieces' own (`#rrggbb`); the
  object's thread then only holds the sequins, and means nothing for stones.
  Absent, the pieces take the color of the object's thread.
- Optional `layout` is `staggered` or `square`: how the rows of a `fill` of
  sequins or stones lie. Both add pieces where rows leave room for one, such as
  in a point. Absent, the fill is a square grid about the middle of the box.
- For stones the same lengths apply with nominal diameters 2, 2.4, 2.8, 3.1,
  4 or 4.8. Shape and fixing are retained but ignored.
- For chenille, `yarn` is `chain` or `moss`, `pattern` is `coil` or `square`,
  `height` is a needle setting (integer 0–10), `size` is stitch length and
  `spacing` row pitch (both 0.5–8). Shape and fixing have no effect.

Stones and design-only chenille are empty groups with the editor's thread
reference. Readers ignoring this extension sew no substitute stitches for
them. A visible chenille guide prevents writing a whole-design stitch cache.
