# The `bx` drawing model

*Part of the Open Embroidery Format specification, draft 0.1 (revised 2026-11-05); referenced from
[SPEC.md §9.9](../SPEC.md#99-lettering-converted-from-a-source-model). Licensed CC BY 4.0, as the specification.*

A font converted from an Embrilliance BX font carries, in `font.lettering` with `model: "bx"`, the
font's lettering settings and every drawing (design object) of the source, complete, in OEF terms.
A reader that implements this model sews the font exactly as the source program does; ThreadReady's
engine is the reference implementation (it maps the members back to its BX renderer's model and
sews them with that renderer). Other readers ignore `lettering` and sew the glyphs' portable
`objects` and stitch sets (§9.4–9.8).

This page lists every member. Units are the source's: lengths in the drawing's own units (its
`frame` and the font's `nativeHeight` set the scale) unless the meaning says a physical length
(0.1 mm). A number is stored as the member's declared storage (`float`: 32-bit float, `int`:
32-bit integer, `ints`: a list of them, `text`, `bytes`); a value the source stored the other way
is written `{ "int": n }` or `{ "float": x }`, since the model reads the two differently.
"Read" says whether ThreadReady's renderer reads the member today; members it does not read yet
are carried so a converted font keeps them.

## `font.lettering`

| Member | Meaning |
|---|---|
| `model` | `"bx"` |
| `fontName`, `letterSpacing`, `wordSpacing`, `height`, `defaultSize`, `outlineKerning` | The source font's name; letter and word spacing; its height and default size (0.1 mm); whether it kerns pair by pair from the outlines |
| `characterMap` | `[name, id]` pairs: a character group name (`A`, `a`, alternates) and the group id its drawing's objects carry in `characterGroups` |
| `fontType` | `digitizer` (drawings re-sewn at any size) or `stitch` (stored stitches, scaled) |
| `nativeHeight` | The size the drawings are drawn at (0.1 mm) |
| `designs` | Every drawing in the source's order; a glyph's `design` is an index into it. A drawing no character uses is kept: order and position matter |
| `geometryPart` | The part holding the drawings' packed point lists (role `geometry`, default `geometry/points.bin`) |
| `foam` (int) | Foam font: the Stitch tab shows Satin Density 4.0 and ordinary columns keep their own underlay props (columnUnderlayFromProps). |
| `nearestPointRule` (int) | Whether lettering may use Nearest Point: 1 turns it off (BebasShadows, Bonk, Magnolia, Family Farmhouse); |
| `sizeRange.min` (float) | Font setting |
| `sizeRange.max` (float) | Font setting |
| `intraRightSide` (float) | Remove hidden stitches within letters (RHS = Remove Hidden Stitches, be-format.md's RHSLic); |
| `monogram` (float) | Monogram-font flag; 0 in all 325 stitch fonts, absent in Digitizer fonts. |
| `standaloneFont` (int) | Present (1) exactly on the 328 Digitizer fonts: a font made in StitchArtist, Embrilliance's digitizer. |
| `preStitched` (int) | Expanded (pre-stitched) font: present (1) exactly on the 325 stitch-type fonts. |
| `basePosition` (int) | A stitch-type font that sets it (non-zero) is not kerned pair by pair: its letters are set by their boxes, `letterSpacing` apart. Every other stitch-type font is kerned by its letters' stitch profiles, as Embrilliance does. |

## A drawing (`designs[i]`)

| Member | Storage | Meaning |
|---|---|---|
| `objects` | | The drawing's elements, in order: one object each |
| `name` | text | The design's name: the character it is for (`Au` for a capital, `a`, `x\\|` alternate, `a\\|"Loop1"` sub-design, `Design`, or text like `Foam`). |
| `sourceKind` | text | Object kind: "Digitizer" (vector glyph) or "expanded" (stitch glyph). |
| `sourceFile` | text | Path of the source machine file the glyph came from ("D:\CurlzApplique\...Upper A 4x4 Hoop.pes"). |
| `stitchType` | int | Pre-stitched (embroidery) design object: 1 on every stitch-type object and only there. |
| `params.centreY` | float | A per-glyph vertical value in Digitizer fonts only: 125 on most capitals and digits of BebasShadows, 18.9 `.`, 1.07 `,`, 69.1 `;`, 87.0 `:`. |
| `note` | text |  |
| `comment` | text |  |
| `params.glyphDataList` | text |  |
| `params.glyphDataTag` | int | The glyph's Grp key followed by TAB (0x300900 = "0\t\0", 611649 = "AU\t"): the glyph's tag in the font's glyph list; |
| `params.defaultSize` | float |  |
| `params.sizeRange.min` | float |  |
| `params.sizeRange.max` | float |  |

## Objects

Each element of a drawing is one object. Its `type` and `form` come from the source element type:

| Source element | `type` | `form` |
|---|---|---|
| `column` | `satin` | `column` |
| `steil` | `satin` | `border` |
| `run` | `run` |  |
| `motif` | `run` | `motif` |
| `fill` | `fill` |  |
| `mfill` | `fill` | `motifFill` |
| `applique` | `applique` |  |
| `line` | `guide` |  |
| (no element type: stored stitches) | `stitches` | |

`guide` objects sew nothing: the baseline guide and traced artwork, kept because the font's scale, baseline and character map read them.

### Members

| Member | Storage | Read | Meaning |
|---|---|---|---|
| `sourceType` | text | read | Element kind. "column" selects the satin-column generator (normalizeDigitizerGenType maps column / satin / satinfw to column). |
| `sourceKind` | text | read | Element bag type, always "Digitizer". The renderer reads list sTyp and object sTyp, not the element one. |
| `name` | text | read | The author's object name. Read for one law: /foam/i on it makes the column a 3D-foam column (own Density pitch, Comp pierce, End0/End1 cuts, no long split, own underlay, takes nothing from the lettering tab). |
| `characterGroups` | ints | read | Character-group ids: the font's Grp<char> table maps each character to a group id, and the glyph object is the one whose elements carry it (resolveCharacterMap). |
| `branch.id` | int | read | Branch id (Embrilliance BRCH): Nearest Point treats the run of elements sharing one non -1 id as one end group and rewrites their brch/brchee lists; |
| `branch.group` | int | read | Branch group: consecutive elements sharing it are one branched object (all underlays first, then the tops, in authored order; |
| `ties.in` | float | read | Authored tie-in. Columns leave it to the thread-boundary law (bxThreadBoundaryTies law 2: a lock at the element's own first pen when that pen is a thread boundary); 0 or absent: law 1 locks the design's first pen. Also … |
| `ties.out` | float | read | Authored tie-out, as tiein at the element's last pen. |
| `params.shift` | float | read, no effect yet | Run lane offset; read only for Line/Run, not for a column. |
| `params.ends.cutStart` | float | read | Foam terminus cut at the terminus nearest the outline's first authored anchor (terminusCuts[0]); |
| `params.ends.cutEnd` | float | read | Foam terminus cut at the other terminus (terminusCuts[1]). |
| `params.spacing` | float | read | Satin density: same-rail distance between penetrations of the top (one rung pair per Density of centre line). |
| `params.pattern.length` | float | read | Pattern length. With Pat 1 (Length Limit) a top leg up to SL + 0.1 mm sews whole and longer legs take pens on an SL grid (bxLengthLimitTop). Also read as the recipe stitch length (column-as-tatami fallback x0.75). |
| `params.pattern.endMargin` | float | read | Length Limit end margin: no split pen within LL of either end of a leg; |
| `params.length` | float | read, no effect yet | A second length. The renderer reads it only as the fallback of SL (stitch length) and of UL (underlay length), both always present, so it is shadowed everywhere. Values sit beside the tatami-like set (minlen/offset/rand… |
| `params.minStitchLength` | float | carried, not read (stitching) | Listed in CONSUMED_PROPS; no read site for elements (the only mention is a comment on fill stitching). Sits with offset/randomness: likely the column's tatami-pattern minimum stitch length. |
| `params.stitchLength` | float | read | Run stitch length; read only for Line/Run. |
| `params.pattern.style` | float | read | Satin pattern. 1 = Length Limit (the hand-brush family: SL/LL split law, whole underlay crossings, its own rung pitch, no centre walk); >= 2 = a preset split-position sequence (BX_PATTERN_PRESET_SEQUENCES) unless patseq… |
| `params.pattern.sequence` | ints | read | Authored split-position sequence: byte 0 = count n (<= 24 used), bytes 1..n = positions across the band in percent (0-100, >100 dropped). |
| `params.split.segments` | int | read | Split segments: minimum number of pieces each rung is split into (generateSatinColumn splitSegments; |
| `params.split.shortStitch` | int | read | Short-stitch toggle as the renderer decodes it: an SS 1 column whose lettering's widest authored incl line exceeds 8.52 mm splits every rung on the centred 4.0 mm staggered grid (otherwise sews every rung whole with no … |
| `params.passes` | int | read | Top-stitch passes (odd keeps start/end, even retraces). |
| `params.rowStyle` | float | read, no effect yet | Row style selector. On fills 2 = serpentine rows (decoded); on a column read into bxColumn.fillStyle, which nothing consumes. |
| `params.fillStyle` | float | read, no effect yet | Second style selector; the renderer reads it only when rev is absent (alias of rev for bxColumn.fillStyle). |
| `params.randomize.primary` | float | read, no effect yet | Randomisation toggle A (FL, then rnd -> bxColumn.randomizeA); |
| `params.randomize.secondary` | float | read, no effect yet | Randomisation toggle B (FR, then SQ -> bxColumn.randomizeB); |
| `params.randomize.rows` | float | carried | Listed in CONSUMED_PROPS; no read site. Likely the tatami randomness. |
| `params.rowOffset` | float | carried, not read (stitching) | Listed in CONSUMED_PROPS; no element read site. Likely the tatami row offset. |
| `params.offsetFraction` | float | carried, not read (stitching) | Listed in CONSUMED_PROPS (motif); no read site at all. On columns it rides with FillType "fill". |
| `params.compensation.absolute` | float | read | The column's own absolute pull compensation. |
| `params.compensation.percent` | float | read | Percentage pull compensation per side: each rung end reaches this share of the wall-to-wall width past its wall (KF Scary&Spooky: 30 -> rungs 1.60x). |
| `params.compensation.maximum` | float | carried, not read (stitching) | Pull compensation maximum (the loader names the block CMN / CPC / CMX). |
| `params.compensation.leftPercent` | float | read | Left pull compensation: percent of each stitch segment added at the end of even segments (after the satin side swap), summed with FLPO (and CPC/Comp in bxSatinPullComp). |
| `params.compensation.rightPercent` | float | read | Right pull compensation (odd segments), as FLP. |
| `params.compensation.leftOffset` | float | read | Left pull offset. The recipe documents it as a tenth-mm offset; applyPullCompensation adds it to FLP as a percent. |
| `params.compensation.rightOffset` | float | read | Right pull offset, as FLPO. |
| `params.compensation.tailLeft` | float | read, no effect yet | Tail compensation at the left terminus (bxColumn.tailCompLeft); |
| `params.compensation.tailRight` | float | read, no effect yet | Tail compensation at the right terminus (bxColumn.tailCompRight); |
| `params.compensation.pushStart` | float | carried | Push compensation at terminus 0 (inferred from the name and the 0/1 pairing like End0/End1; |
| `params.compensation.pushEnd` | float | carried | Push compensation at terminus 1 (inferred). |
| `params.underlay.edgeRun` | int | read | Edge Run underlay on/off. With FoamFont (columnUnderlayFromProps) it replaces the tab's Edge Run; any non-zero ER (read as float and as int) also adds the recipe edge-run style, which switches a column to the three-phas… |
| `params.underlay.types` | int | read | Underlay type bit mask. 0x01 satin (zigzag) underlay (FoamFont columns; rung lean); 0x02 perpendicular (on a column it enables the recipe edge-run style like ER); 0x04 diagonal, 0x08 opposite diagonal, 0x10 extra (each … |
| `params.underlay.inset` | float | read | Underlay inset from the satin wall (the Edge Run inset when the column keeps its own underlay, FoamFont). |
| `params.underlay.spacing` | float | read | Zigzag underlay same-rail spacing (FoamFont columns: the tab's Satin underlay density; |
| `params.underlay.stitchLength` | float | read | Underlay walk stitch length (foam centre walk at exactly UL; |
| `params.underlay.listCount` | int | read, no effect yet | Underlay list count (bxColumn.underlayListCount); |
| `params.gradient.endSpacing` | float | read | Gradient final density (decoded on fills as mm, pass 102). |
| `params.gradient.style` | float | read, no effect yet | Gradient style selector (fills: 0 none, 1 increasing, 2 decreasing, 3 open centre, 4 open ends). |
| `params.run.kind` | int | read | Run type (Line/Run only; RunType 7 rope leaves ties to thread boundaries). |
| `params.run.extraPasses` | float | read | Run repeat count (Line/Run only). |
| `params.run.doubleBack` | int | read | double-back toggle: non-zero sews a double run |
| `params.angle` | float | read | Run angle (Line/Run). On a column the case-blind read of "angle" puts it on the recipe's generic edge-run pass (underlay angle), which column underlays do not use. |
| `params.width` | float | read | Run / satin border width; read only for Line/Run and Steil. |
| `params.run.autofillShare` | float | read, no effect yet | AutoFill contribution; resolved, unused |
| `params.travel.alongOutline` | float | read | Travel mode: non-zero moves between the fill's sections, and from its entry to the first, as a running stitch ON the outline (2.5 mm steps); |
| `params.travel.inset` | float | read | Underlay inset from the outline: the lap's and rows' inset; |
| `params.motifLayout.height` | float | read, no effect yet | Motif Fill tile height override; 0 = the motif's own. Not read (the motif fill reads the fragment's own height). |
| `params.motifLayout.gap` | float | carried | Motif Fill gap between tiles. Not read. |
| `params.motifLayout.rotation` | float | carried | Motif Fill per-tile rotation. Not read. |
| `params.fillType` | text | carried, not read (stitching) | Fill type, "fill". Not read. |
| `params.embeddedPattern` | ints | carried, not read (stitching) | Embedded fill-pattern definition block. Unread (registry: stitching). |
| `params.curvedRows` | int | carried, not read (stitching) | Curved-fill flag (Honeycomb's 3 ornament fills that carry curve0). |
| `params.motif.present` | text | read | the motif fragment: a serialized Digitizer design (IDMDTL inline-named bags, float32 point records) holding the link outline, its ss pair, a cached stitches list and the design bag (width/height/gap/rot/Size). |
| `params.motif.densityGradient` | float | carried | unknown motif-bag member, always 0 (be-format.md motif props: mgdns, doff, density, motf); |
| `params.cover.style` | int | read | Appliqué cover style (0 zigzag, 1 position only, 2 satin, 3 satin/zigzag, 4 blanket); |
| `params.cover.width` | float | read | Fallback of Width (shadowed: Width is always present); |
| `params.tackDown.inset` | float | read | Tack-down inset from the outline; at 0 the generator uses 1.0 mm. |
| `params.materialFill` | float | carried | Listed in CONSUMED_PROPS (appliqué) with no read site anywhere. |
| `params.applique.materialStop` | float | carried, not read (stitching) | Appliqué material stop (cf. the appliqué mat, Material colour 0x64C8FF). Not read. |
| `params.applique.positionStop` | float | carried, not read (stitching) | Appliqué position stop. Not read. |
| `params.applique.materialInset` | float | carried | Appliqué material inset (inferred from the appliqué mi beside mat). |
| `params.applique.positionInset` | float | carried | Appliqué position inset (inferred from pi beside pos). |
| `params.placement.noStop` | float | carried | Unknown applique setting (BE writer int32 0); |
| `params.applique.dieCut` | float | carried | Unknown (perhaps a die-cut appliqué mode). |
| `params.columnStyle` | float | carried, not read (stitching) | Column style code from the Stitch tab (5 looked like "Foam" and is not the foam key; |
| `params.borderStyle` | float | carried | Border style code. Not read. |
| `params.zigzag` | float | carried | Unknown (perhaps zigzag instead of satin). |
| `params.knotTie` | float | carried, not read (stitching) | Unknown flag (a live decode target); set to 1 on runs, appliques, fills, motifs and satin borders, 0 on the 4 columns that carry it. |
| `params.extraWidth` | float | carried, not read (stitching) | Unknown width flag; "the satin-border writer sets it". Not read. |
| `params.variableWidth` | float | carried | Unknown width flag (always 0). Not read. |
| `params.transparency` | float | carried, not read (unknown) | Probably the editor display transparency (registry: unknown). |
| `params.transparencyCount` | float | carried | Unknown, always 0 (Kalam_AikaStitch). Not read; not in the registry. |
| `colorLayer` | int | carried, not read (stitching) |  |

### Members whose meaning depends on the element type

| Element | Member | Storage | Meaning |
|---|---|---|---|
| `steil` | `params.bandWidth` | float | Band width: the band's rails sit Width / 2 either side of each loop. |
| `steil` | `params.borderWidthFlag` | float | Fallback of Width (shadowed: Width is always present); |
| `fill` | `params.stitchLength` | float | Top-stitch length: the length of each stitch along a row (penetrations on the SL lattice for PAT != 0; |
| `fill` | `params.minRowSegment` | float | Minimum scan-line segment: a row piece shorter than this is dropped by the partitioner (FillPattern.minSegmentLength). |
| `fill` | `params.tatamiLength` | float | Embrilliance's Fill-tab stitch Length (be-format lists it with angle/density/minlen/offset/randomness as the tatami group). |
| `mfill` | `params.stitchLength` | float | Pattern length. With Pat 1 (Length Limit) a top leg up to SL + 0.1 mm sews whole and longer legs take pens on an SL grid (bxLengthLimitTop). Also read as the recipe stitch length (column-as-tatami fallback x0.75). |
| `mfill` | `params.minRowSegment` | float | Length Limit end margin: no split pen within LL of either end of a leg; |
| `mfill` | `params.tatamiLength` | float | A second length. The renderer reads it only as the fallback of SL (stitch length) and of UL (underlay length), both always present, so it is shadowed everywhere. Values sit beside the tatami-like set (minlen/offset/rand… |
| `applique` | `params.placement.stitchLength` | float | Placement / tack-down run stitch length (the applique generator's pattern.stitchLength via the SL alias) and the zigzag edge's lead-in run. |
| `applique` | `params.cover.spacing` | float | Cover spacing: a satin cover's same-rail advance (per penetration density/2); |

### `geometry`

Point lists: `{ "at": <offset> }` names a record in the geometry part (or `points` and `flags` inline). A record is a varint point count, a varint 1 when node flags follow, then per point the zigzag-varint difference from the previous point (x, then y, from (0, 0)), then per point the zigzag-varint flags (anchor, Bézier handle, soft point, sub-path start, ...). `geometryOrder` keeps the lists' source order. A list that holds several sub-paths carries their properties in `segments`.

| Member | Meaning |
|---|---|
| `outline` | The column's closed contour: the satin's boundary, in which the generator finds the two walls (ss / incl split them), the end caps and the ring seam. |
| `holes` (array) |  |
| `entryExit` | Start/stop pair: ss[0] the authored entry, ss[1] the authored exit. |
| `directionLines` | Inclination (direction) lines as consecutive point pairs: the rung directions the angle-line walker snaps to, the terminal cap and wall classification, the axial-mean fill angle, the per-glyph / per-lettering widest lin… |
| `frame` | The design's affine basis: its first edge length sets the font's coordinate scale (deriveScaleFactor reads the FIRST xfrm in the font); |
| `branchEntry` | Branch start hint: its FIRST point is the column's preferred run start (branchStart); |
| `branchExit` | Branch end hint: its LAST point is the preferred run end (branchEnd); |
| `pathTrack` | A second anchor polyline near the outline (same flag vocabulary: 0x10 / 0x30 / 0x10000 / 0x20000, no handles), 1-2 mm off it; |
| `holeTracks` (array) |  |
| `primitive` | Parametric primitive: its presence marks the element as a dot (shapePrimitive: foam dot scan satin, decoration). |
| `carveLines` (array) | A carving-line list (empty). Not read and not on the geometry allow-list (harmless only because it has no points). |
| `curveGuides` (array) | A curve guide (23-point Bezier with anchor/handle/soft flags; |
| `fillBoundary` | The fill engine's flattened closed boundary of the object (outline then holes as subpaths): 0x10000 marks a subpath start, 0x10002 the hole subpath start. |
| `stitches` | stored-stitch block. On a Line it is ALWAYS EMPTY: 15090 lists in 277 stitch-type fonts, 0 points each. Stored stitches elsewhere (gentype-less elements) replay as: every point a STITCH at (round(x scale), round(-y scal… |

#### Point-list properties

| Member | Storage |
|---|---|
| `kind` | text |
| `closed` | int |
| `bezier` | int |
| `simpleSpline` | int |
| `shape` | text |
| `size` | ints |
| `originalWidth` | float |
| `originalHeight` | float |
| `lastHorizontalDensity` | float |
| `lastVerticalDensity` | float |

### `threads` (colour layers)

Each object's colour layers, in order: `label` (the layer's name as stored), `color` (`#RRGGBB`, or `colorref` when the source value carries more than a colour), and:

| Member | Storage | Meaning |
|---|---|---|
| `colorName` | text | Repeats the header name: equal on 108,124 of 108,124 layers. |
| `brand` | text | Thread chart / maker label ("Brother Embroidery", "Madeira Thread Chest", "Font color", "Wilcom", "Default"). |
| `code` | text | Catalogue id as text ("1248", "002"); empty on 34,745. |
| `chart` | text | Thread chart ("Madeira", "Brother Embroidery", "Marathon Rayon 40"). |
| `brandName` | text | Thread manufacturer ("Isacord", "Wilcom"). |
| `number` | text | Catalogue number as text ("019", "5"). |
| `usage` | int | NOT a catalogue number (the registry's reading): a cached thread-usage figure. |
| `params.layerValue` | int | Code tied to the chart: UC 10 with fileReference 1 / Brother Embroidery (6,273), UC 1 with Sulky/Isacord/Madeira charts (325). |
| `params.appliqueLayer` | int | Appliqué stage of the layer: 1 = placement/position ("Applique Position" x218, "Applique Pos." x135), 2 = material/tack-down ("Applique Material" x148, "Applique Mat." x104, or the fabric's colour name). |

### `motifTemplate`

A motif run's or motif fill's decoded link or tile: `points`/`flags`, `width`, `height`, `gap`, `rotation`, `designSpan`, `entryExit`, `stitchSpan`, `designBox`, and for a tile its `fillElements` (`outline`, `angle`, `spacing`, `stitchLength`). Stamp sizes are physical (0.1 mm), not scaled with the glyph.

## Left out

The source editor's own state is not carried: identifiers, in-memory pointers, caches (bounds, stitch and jump counts), view settings, file paths, thumbnails, checksums.
