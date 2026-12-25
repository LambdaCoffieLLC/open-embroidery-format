# Extension `oef.editor`: fill and outline settings

Part of the Open Embroidery Format specification, draft 0.1; licensed CC BY 4.0, as the specification.

This document is generated from ThreadReady Studio's stitch catalog, the reference implementation of
[oef.editor](./oef.editor.md). It is informative for the `oef.editor` extension version 3: it lists the
fill and outline types an object's `fill.type` and `stroke.type` name, and the settings Studio keeps
under each in the object's `fill.params` (its `fillOptions`), `stroke.params` (its `strokeOptions`)
and `finishing`. A reader keeps keys it does not know.

It lists 13 fill types, 19 outline types and 113 settings.

## Reading the tables

- **Key**: the member name in the bag. A bag holds only the settings the person set; an absent key
  means the default.
- **Value**: what is stored. A *length* is in document units ([SPEC §4.1](../SPEC.md#41-units)):
  millimeters = value / `unitsPerMm`. The tables give lengths in millimeters; Studio writes
  `unitsPerMm` 10, so 4.5 mm is stored as `45`. An *angle* is in degrees, a *number* or *whole
  number* has no unit, a *choice* is one of the stored values listed (its label in brackets), and a
  *toggle* is `true` or `false`.
- **Range and step** (in Value): what the editor offers. A reader accepts values outside it. Studio sews a
  length from half its minimum to ten times its maximum and holds any other number (but a full-circle
  angle) to its range, so a damaged file cannot ask for stitches without end.
- **Default**: the value when the key is absent. Where the starting value depends on the fabric,
  the cotton value is shown, and [Defaults by fabric](#defaults-by-fabric) lists the others.
- **Applies**: when the setting is used. A setting that does not apply is kept but changes nothing.
- A bag keeps its keys when the type changes, so a bag may hold settings of a type the object no
  longer has. They change nothing while that type is not chosen.

## Fill types

Stored in `fill.type` (and `newObjects.fill`). Settings are in `fill.params`.

| Stored value | Label | Picker group | Hint |
|---|---|---|---|
| `none` | None | Standard | No fill: only the outline is sewn |
| `tatami` | Tatami (standard fill) | Standard | Rows of stitches side by side: the usual solid fill |
| `auto-column` | Satin | Standard | Long stitches from edge to edge, for narrow shapes like stems and bars |
| `contour` | Contour | Standard | Rows that follow the outline inward |
| `radial` | Radial | Decorative | Stitches fanning out from the middle, solid or as rays |
| `spiral` | Spiral | Decorative | One line winding out from the middle |
| `echo` | Echo | Decorative | Rings that repeat the outline, as in echo quilting |
| `motif` | Motif (pattern fill) | Decorative | Rows of a small repeated shape |
| `stipple` | Stipple | Decorative | One wandering line, as in free-motion quilting |
| `cross-stitch` | Cross-stitch | Decorative | A grid of small crosses |
| `lace` | Lace net | Decorative | An open net sewn as one thread: a lace background, on fabric or standing free |
| `tartan` | Tartan | Decorative | Stripes of several threads crossing both ways, as in checked cloth |
| `satin-column` | Satin column | Standard, only for an object with column rails | Stitches from one rail to the other, turning with the rungs |

## Outline types

Stored in `stroke.type` (and `newObjects.stroke`). Settings are in `stroke.params`.

| Stored value | Label | Picker group | Hint |
|---|---|---|---|
| `none` | None | Standard | No outline: only the fill is sewn |
| `running` | Running stitch | Standard | A single line of stitches |
| `bean` | Bean (triple) stitch | Standard | Each stitch sewn three times: a bold line |
| `double-run` | Double run | Standard | A running stitch there and back, ending where it started |
| `satin` | Satin border | Standard | A solid band of stitches across the line |
| `zigzag` | Zigzag | Standard | An open zigzag across the line |
| `backstitch` | Backstitch | Hand-stitch look | Each stitch steps back over the last: a solid, slightly raised line |
| `stemstitch` | Stem stitch | Hand-stitch look | Slanted stitches that overlap like a rope |
| `chain` | Chain stitch | Hand-stitch look | A row of linked loops |
| `sashiko` | Sashiko | Hand-stitch look | Even dashes with gaps between, as in sashiko quilting |
| `e-stitch` | Blanket stitch (E-stitch) | Decorative | A line with teeth to one side, for appliqué and edges |
| `overlock` | Overlock edge (merrow look) | Decorative | A raised, slanted edge like the wrapped border of a bought patch |
| `fringe` | Fringe | Decorative | Long loose loops to one side of the line, to cut free once it is sewn |
| `buttonhole` | Buttonhole | Decorative | Two narrow satins either side of a slit, with a bar at each end |
| `motif` | Motif run | Decorative | A small shape repeated along the line |
| `cross-stitch-walk` | Cross-stitch line | Decorative | A row of crosses or stars along the line |
| `candlewick` | Candlewick knots | Decorative | Woven knots along the line |
| `french-knot` | French knots | Decorative | Small round knots along the line |
| `manual` | Manual stitches | Standard, only for an object that is manual stitches already | The needle goes down at each point you placed, and nowhere else |

## Underlay kinds

Stored in `underlay` (and `newObjects.underlay`), a list of kinds. Their settings are in `finishing`.

| Stored value | Label | Hint |
|---|---|---|
| `edge-run` | Edge run | A run just inside the edge: holds the outline in place |
| `zigzag` | Zigzag | A loose zigzag across a satin: lifts it off the fabric |
| `center-walk` | Center walk | A run down the middle: for narrow columns |
| `perpendicular` | Tatami | Open rows at right angles to the fill, under a tatami fill: stops large fills sinking in |
| `auto` | Automatic | Chooses from the fill, the size of the shape and the fabric: rows of tatami under a large fill, two sets on a stretchy fabric |

## Fill settings (`fillOptions`)

### `none`: None

No fill: only the outline is sewn.

No settings.

### `tatami`: Tatami (standard fill)

Rows of stitches side by side: the usual solid fill.

| Key | Value | Default | Label and hint | Applies |
|---|---|---|---|---|
| `spacing` | length: 0.1 mm to 6 mm, step 0.005 mm | 0.2 mm (follows the fabric; cotton) | Density: Smaller is denser. Measured the usual way, on every second row: 0.40 lays a row of thread every 0.20 mm. The editor shows this, 2 times the stored value given here. | Always |
| `angle` | angle, degrees: 0° to 360°, step 1° | 0° | Angle: The direction the rows run | Always |
| `pattern` | choice: `Tatami` (Tatami (standard)), `None` (Plain rows), `Brick` (Brick), `Snake` (Snake), `Waves` (Waves), `Waves 2` (Waves 2), `Scales` (Scales), `Scales 2` (Scales 2), `Corn Row 1` (Corn row 1), `Corn Row 2` (Corn row 2), `Diamond 1` (Diamond 1), `Diamond 2` (Diamond 2), `Diamond 3` (Diamond 3), `Chevron` (Chevron), `Basket` (Basket), `Zig-Zag` (Zigzag), `Wicker` (Wicker), `Texture` (Texture) | `Tatami` | Pattern: Where the needle points fall from row to row: they draw the texture of the fill | Always |
| `stitchLength` | length: 1 mm to 8 mm, step 0.1 mm | 3.5 mm (follows the fabric; cotton) | Stitch length: How long each stitch in a row is | Always |
| `offset` | number: 0 to 1, step 0.01 | 0.3333 | Row offset: How far each row's needle points shift from the row before, as a part of a stitch. Plain rows only: a pattern sets its own. | Only when `pattern` is `None` (plain rows); a value already set is kept with any pattern |
| `gradient` | choice: `none` (None), `linear` (Dense to open), `reverse-linear` (Open to dense), `sinusoidal` (Open in the middle), `inverse-sinusoidal` (Dense in the middle) | `none` | Gradient: Changes the density across the shape, from Density to the open spacing: for shading and blends. Turn the fill angle to turn it. | Always |
| `gradientMax` | length: 0.2 mm to 6 mm, step 0.005 mm | 1.2 mm | Open spacing: The density where the gradient is most open, measured as Density is The editor shows this, 2 times the stored value given here. | Only when `gradient` is not `none` |
| `feather` | choice: `none` (None), `both` (Both ends of the rows), `left` (One end of the rows), `right` (The other end) | `none` | Feather edge: Ends the rows at uneven lengths, so the edge is soft and jagged: for fur, feathers and blends. Turn the fill angle to feather another edge. | Always |
| `featherAmount` | length: 0.5 mm to 10 mm, step 0.1 mm | 2 mm | Feather depth: How far in the shortest rows stop | Only when `feather` is not `none` |
| `featherStyle` | choice: `sawtooth` (Steps), `alternating` (Every other row), `random` (Uneven) | `sawtooth` | Feather shape | Only when `feather` is not `none` |

### `auto-column`: Satin

Long stitches from edge to edge, for narrow shapes like stems and bars.

| Key | Value | Default | Label and hint | Applies |
|---|---|---|---|---|
| `spacing` | length: 0.2 mm to 3 mm, step 0.01 mm | by the width sewn: 0.40 mm up to 3 mm wide, closing up to 0.30 mm from 6 mm (follows the fabric; cotton) | Density: The distance between stitches along the shape. Smaller is denser. Automatic goes by how wide the satin is. | Always |
| `maxStitchLength` | length: 3 mm to 12 mm, step 0.1 mm | 6 mm | Split over: A stitch longer than this is split with needle points in between, so long stitches do not snag | Always |
| `splitPattern` | choice: `hidden` (Hidden (spread out)), `straight` (Straight line), `staggered` (Staggered), `chevron` (Chevron), `wave` (Wave), `drawn` (Along lines I draw) | `hidden` | Split pattern: Lays the needle holes on a line that shows as a groove in the satin, such as the vein of a leaf. Where it is under 3 mm wide it has none. | Always |
| `splitRepeat` | length: 3 mm to 40 mm, step 0.1 mm | 8 mm | Pattern length: How long one repeat of the pattern is along the satin | Only when `splitPattern` is `staggered`, `chevron` or `wave` |
| `shortStitching` | toggle: `true` or `false` | `true` | Curves: Shortens every other stitch on the inside of a curve, so the thread does not bunch there | Always |
| `freestanding` | toggle: `true` or `false` | `false` | Freestanding: Sews a fine net under the satin first, so it holds together after water-soluble backing is rinsed away. Let it lie over what it joins by 1 mm or more. | Always |

### `contour`: Contour

Rows that follow the outline inward.

| Key | Value | Default | Label and hint | Applies |
|---|---|---|---|---|
| `spacing` | length: 0.1 mm to 2 mm, step 0.01 mm | 0.4 mm (follows the fabric; cotton) | Density: The distance from one ring to the next. Smaller is denser. | Always |
| `stitchLength` | length: 1 mm to 8 mm, step 0.1 mm | 3.5 mm (follows the fabric; cotton) | Stitch length | Always |

### `radial`: Radial

Stitches fanning out from the middle, solid or as rays.

| Key | Value | Default | Label and hint | Applies |
|---|---|---|---|---|
| `style` | choice: `dense` (Solid), `starburst` (Starburst rays), `art-deco` (Art deco rays) | `dense` | Style: Solid covers the shape with satin stitches round the middle; the others sew rays of running stitch | Always |
| `spacing` | length: 0.2 mm to 2 mm, step 0.01 mm | 0.4 mm (follows the fabric; cotton) | Density: The distance between stitches at the outer edge. Smaller is denser. | Only when `style` is `dense` |
| `stitchLength` | length: 1.5 mm to 8 mm, step 0.1 mm | 3.5 mm | Stitch length: Longer stitches are split into ones this long | Only when `style` is `dense` |
| `innerRadius` | length: 0.2 mm to 6 mm, step 0.1 mm | 0.4 mm | Center hole: The stitches stop this far from the middle, so they do not pile up there | Only when `style` is `dense` |
| `rayAngle` | angle, degrees: 3° to 45°, step 0.5° | 7.5° | Ray angle: The angle between one ray and the next. Smaller is more rays. | Only when `style` is `starburst` or `art-deco` |
| `rayStitchLength` | length: 1 mm to 6 mm, step 0.1 mm | 2.5 mm | Stitch length: How long each stitch along a ray is | Only when `style` is `starburst` or `art-deco` |
| `centreRing` | toggle: `true` or `false` | `true` | Center: Ends the rays on rings of different sizes, so they do not all meet at one spot. Off: every ray runs to the center hole. | Only when `style` is `starburst` or `art-deco` |
| `centreRadius` | length: 0.2 mm to 8 mm, step 0.1 mm | 0.5 mm | Center hole: The rays stop this far from the middle | Only when `style` is `starburst` or `art-deco` and `centreRing` is `false` |

### `spiral`: Spiral

One line winding out from the middle.

| Key | Value | Default | Label and hint | Applies |
|---|---|---|---|---|
| `spacing` | length: 0.1 mm to 2 mm, step 0.01 mm | 0.4 mm | Density: The distance from one turn of the spiral to the next. Smaller is denser. | Always |
| `stitchLength` | length: 1 mm to 8 mm, step 0.1 mm | 3.5 mm | Stitch length | Always |

### `echo`: Echo

Rings that repeat the outline, as in echo quilting.

| Key | Value | Default | Label and hint | Applies |
|---|---|---|---|---|
| `mode` | choice: `inward` (Inside the shape), `outward` (Outside the shape), `both` (Inside and outside) | `inward` | Rings: Inside fills the shape with rings; outside sews rings around it, on the fabric beyond the shape | Always |
| `spacing` | length: 0.5 mm to 8 mm, step 0.1 mm | 1.2 mm | Ring gap: The distance from one ring to the next | Always |
| `rings` | whole number: 1 to 20, step 1 | 3 | Rings outside: How many rings are sewn around the shape. Inside, rings are sewn until they run out of room. | Only when `mode` is `outward` or `both` |
| `stitchLength` | length: 1 mm to 8 mm, step 0.1 mm | 3.5 mm | Stitch length | Always |
| `includeOutline` | toggle: `true` or `false` | `false` | Outline: Adds a ring on the outline itself | Always |

### `motif`: Motif (pattern fill)

Rows of a small repeated shape.

| Key | Value | Default | Label and hint | Applies |
|---|---|---|---|---|
| `motif` | motif id: one of the ids under Motifs | `diamond` | Motif: The shape that is repeated | Always |
| `width` | length: 1.5 mm to 15 mm, step 0.1 mm | the chosen motif's own width (see Motifs): 3 mm with the first motif | Size: The length of one motif along its row | Always |
| `height` | length: 1 mm to 15 mm, step 0.1 mm | follows `width`, in the chosen motif's proportions: 3 mm with the first motif | Height: The height of one motif. It follows the size until you set it. | Always |
| `gapY` | length: 0 mm to 10 mm, step 0.1 mm | 3 mm | Row gap: The space between one row of motifs and the next | Always |
| `gapX` | length: 0 mm to 10 mm, step 0.1 mm | 3 mm | Motif gap: The space between one motif and the next in a row | Always |
| `between` | choice: `trim` (Trim), `jump` (Jump) | `trim` | Between: Trim cuts the thread after each motif. Jump leaves it across the gap for you to cut by hand: quicker on the machine. A move over 6 mm is cut either way. | A drawing saved as separate motifs. Only when `motif` holds a drawing with `apart` set |
| `angle` | angle, degrees: 0° to 360°, step 1° | 0° | Angle: The direction the rows run | Always |

### `stipple`: Stipple

One wandering line, as in free-motion quilting.

| Key | Value | Default | Label and hint | Applies |
|---|---|---|---|---|
| `spacing` | length: 1 mm to 10 mm, step 0.1 mm | 4 mm | Loop size: How far apart the wandering line keeps from itself | Always |
| `stitchLength` | length: 0.8 mm to 6 mm, step 0.1 mm | 1.6 mm | Stitch length: The longest stitch along the line | Always |
| `lobeVariation` | number: 0 to 1, step 0.05 | 0.5 | Wander: How much the loops vary in size: 0 keeps them even, 1 makes long sweeps | Always |

### `cross-stitch`: Cross-stitch

A grid of small crosses.

| Key | Value | Default | Label and hint | Applies |
|---|---|---|---|---|
| `gridSize` | length: 0.5 mm to 6 mm, step 0.1 mm | 2.5 mm | Cross size: The side of one cross | Always |
| `angle` | angle, degrees: 0° to 360°, step 1° | 0° | Angle: Turns the grid of crosses | Always |

### `lace`: Lace net

An open net sewn as one thread: a lace background, on fabric or standing free.

| Key | Value | Default | Label and hint | Applies |
|---|---|---|---|---|
| `net` | choice: `diamond` (Diamonds), `square` (Squares), `triangle` (Triangles), `star` (Stars) | `diamond` | Net: The pattern the lines of the net make | Always |
| `spacing` | length: 1 mm to 10 mm, step 0.1 mm | 3 mm | Gap: The distance from one line of the net to the next. Smaller is stronger. | Always |
| `angle` | angle, degrees: 0° to 360°, step 1° | 0° | Angle: Turns the net | Always |
| `stitchLength` | length: 1 mm to 6 mm, step 0.1 mm | 2.5 mm | Stitch length: The longest stitch along the net. Shorter stitches hold more firmly. | Always |
| `freestanding` | toggle: `true` or `false` | `true` | Freestanding: Sews the net twice, strong enough to stand by itself once water-soluble backing is rinsed away. Off: once, for a net on fabric. | Always |

### `tartan`: Tartan

Stripes of several threads crossing both ways, as in checked cloth.

| Key | Value | Default | Label and hint | Applies |
|---|---|---|---|---|
| `size` | number: 25 % to 400 %, step 5 % | 100 % | Size: Makes every stripe wider or narrower together | Always |
| `angle` | angle, degrees: -180° to 180°, step 5° | 0° | Angle: Turns the whole pattern. 45 puts it on the bias. | Always |
| `spacing` | length: 0.3 mm to 1.2 mm, step 0.05 mm | 0.55 mm | Row gap: From one row to the next. The stripes cross, so each way is sewn open and both show. | Always |
| `stitchLength` | length: 1.5 mm to 6 mm, step 0.1 mm | 3.5 mm | Stitch length: The length of the stitches along the stripes | Always |
| `base` | toggle: `true` or `false` | `true` | Under layer: Open rows of the first thread under the stripes. They hold the fabric and keep it from showing through. | Always |

### `satin-column`: Satin column

Stitches from one rail to the other, turning with the rungs.

| Key | Value | Default | Label and hint | Applies |
|---|---|---|---|---|
| `spacing` | length: 0.2 mm to 3 mm, step 0.01 mm | by the width sewn: 0.40 mm up to 3 mm wide, closing up to 0.30 mm from 6 mm (follows the fabric; cotton) | Density: The distance between stitches along the column. Smaller is denser. Automatic goes by how wide the column is. | Always |
| `split` | toggle: `true` or `false` | `true` | Long stitches: Puts needle points part-way across where the column is wide, so no stitch is long enough to snag. Off: stitches go right across, up to 12.1 mm. | Always |
| `splitLength` | length: 3 mm to 12 mm, step 0.1 mm | 7 mm | Split over: A stitch longer than this is split, into pieces of 6 mm at most | Only when `split` is `true` |
| `splitPattern` | choice: `hidden` (Hidden (spread out)), `straight` (Straight line), `staggered` (Staggered), `chevron` (Chevron), `wave` (Wave), `drawn` (Along lines I draw) | `hidden` | Split pattern: Lays the needle holes on a line that shows as a groove in the satin, such as the vein of a leaf. Where it is under 3 mm wide it has none. | Always |
| `splitRepeat` | length: 3 mm to 40 mm, step 0.1 mm | 8 mm | Pattern length: How long one repeat of the pattern is along the satin | Only when `splitPattern` is `staggered`, `chevron` or `wave` |
| `shortStitching` | toggle: `true` or `false` | `true` | Curves: Shortens every other stitch on the inside of a curve, so the thread does not bunch there | Always |
| `freestanding` | toggle: `true` or `false` | `false` | Freestanding: Sews a fine net under the column first, so it holds together after water-soluble backing is rinsed away. Let it lie over what it joins by 1 mm or more. | Always |

## Outline settings (`strokeOptions`)

### `none`: None

No outline: only the fill is sewn.

No settings.

### `running`: Running stitch

A single line of stitches.

| Key | Value | Default | Label and hint | Applies |
|---|---|---|---|---|
| `stitchLength` | length: 1 mm to 8 mm, step 0.1 mm | 2.5 mm | Stitch length | Always |

### `bean`: Bean (triple) stitch

Each stitch sewn three times: a bold line.

| Key | Value | Default | Label and hint | Applies |
|---|---|---|---|---|
| `stitchLength` | length: 1 mm to 8 mm, step 0.1 mm | 2.5 mm | Stitch length | Always |

### `double-run`: Double run

A running stitch there and back, ending where it started.

| Key | Value | Default | Label and hint | Applies |
|---|---|---|---|---|
| `stitchLength` | length: 1 mm to 8 mm, step 0.1 mm | 2.5 mm | Stitch length | Always |

### `satin`: Satin border

A solid band of stitches across the line.

| Key | Value | Default | Label and hint | Applies |
|---|---|---|---|---|
| `width` | length: 0.5 mm to 6 mm, step 0.1 mm | 3.5 mm (follows the fabric; cotton) | Width: How wide the satin border is | Always |
| `spacing` | length: 0.1 mm to 2 mm, step 0.005 mm | by the width sewn: 0.40 mm up to 3 mm wide, closing up to 0.30 mm from 6 mm (follows the fabric; cotton) | Density: The gap between stitches along one edge of the border. Smaller is denser. Automatic goes by how wide the border is. The editor shows this, 2 times the stored value given here. | Always |
| `shortStitches` | toggle: `true` or `false` | `true` | Corners: Shortens every other stitch on the inside of a corner or curve, so the thread does not bunch there | Always |
| `freestanding` | toggle: `true` or `false` | `false` | Freestanding: Sews a fine net under the border first, so it holds together after water-soluble backing is rinsed away. Let it lie over what it joins by 1 mm or more. | Always |

### `zigzag`: Zigzag

An open zigzag across the line.

| Key | Value | Default | Label and hint | Applies |
|---|---|---|---|---|
| `width` | length: 0.5 mm to 6 mm, step 0.1 mm | 3 mm | Width: How wide the zigzag is | Always |
| `spacing` | length: 0.5 mm to 6 mm, step 0.1 mm | 2 mm | Spacing: The distance from one point of the zigzag to the next | Always |

### `backstitch`: Backstitch

Each stitch steps back over the last: a solid, slightly raised line.

| Key | Value | Default | Label and hint | Applies |
|---|---|---|---|---|
| `stitchLength` | length: 1 mm to 8 mm, step 0.1 mm | 3.5 mm | Stitch length | Only when the object has no fill; with a fill: follows the fill's stitch length |

### `stemstitch`: Stem stitch

Slanted stitches that overlap like a rope.

| Key | Value | Default | Label and hint | Applies |
|---|---|---|---|---|
| `stitchLength` | length: 1 mm to 8 mm, step 0.1 mm | 3.5 mm | Stitch length | Only when the object has no fill; with a fill: follows the fill's stitch length |
| `width` | length: 0.8 mm to 6 mm, step 0.1 mm | 2 mm | Thickness: How long each slanted stitch is: longer makes a thicker rope | Always |
| `rotation` | angle, degrees: 10° to 80°, step 1° | 45° | Slant: The angle of each stitch to the line | Always |

### `chain`: Chain stitch

A row of linked loops.

| Key | Value | Default | Label and hint | Applies |
|---|---|---|---|---|
| `length` | length: 1.5 mm to 8 mm, step 0.1 mm | 3.5 mm | Link length | Always |
| `width` | length: 0.8 mm to 6 mm, step 0.1 mm | 2.1 mm | Link width | Always |

### `sashiko`: Sashiko

Even dashes with gaps between, as in sashiko quilting.

| Key | Value | Default | Label and hint | Applies |
|---|---|---|---|---|
| `stitchLength` | length: 1 mm to 8 mm, step 0.1 mm | 3.5 mm | Stitch length | Only when the object has no fill; with a fill: follows the fill's stitch length |

### `e-stitch`: Blanket stitch (E-stitch)

A line with teeth to one side, for appliqué and edges.

| Key | Value | Default | Label and hint | Applies |
|---|---|---|---|---|
| `width` | length: 1 mm to 10 mm, step 0.1 mm | 3 mm | Tooth length: How far the teeth reach from the line | Always |
| `spacing` | length: 1.5 mm to 15 mm, step 0.1 mm | 5 mm | Spacing: The distance from one tooth to the next | Always |
| `side` | choice: `left` (The left of the line), `right` (The right of the line) | `left` | Teeth on: On an open line. On a closed shape the teeth always point inward. | Always |

### `overlock`: Overlock edge (merrow look)

A raised, slanted edge like the wrapped border of a bought patch.

| Key | Value | Default | Label and hint | Applies |
|---|---|---|---|---|
| `width` | length: 3.5 mm to 5.5 mm, step 0.1 mm | 4.2 mm | Width: How wide the edge is. Half of it lies each side of the line. | Always |
| `spacing` | length: 0.3 mm to 0.6 mm, step 0.01 mm | 0.38 mm | Density: The distance between stitches along the edge. Smaller is denser. | Always |
| `slant` | angle, degrees: 0° to 30°, step 1° | 15° | Slant: How far the stitches lean, as the thread of an overlocked edge does | Always |
| `ridge` | toggle: `true` or `false` | `true` | Ridge: A run of short stitches over the edge, just in from its inside, like the locking thread of an overlock | Always |
| `doubleUnderlay` | toggle: `true` or `false` | `true` | Padding: Two zigzag layers under the edge instead of one, so it stands higher | Always |

### `fringe`: Fringe

Long loose loops to one side of the line, to cut free once it is sewn.

| Key | Value | Default | Label and hint | Applies |
|---|---|---|---|---|
| `length` | length: 3 mm to 10 mm, step 0.1 mm | 8 mm | Loop length: How far the loops reach from the line. A machine sews nothing longer than about 12 mm in one stitch. | Always |
| `side` | choice: `out` (Outside or left), `in` (Inside or right) | `out` | Loose side: Where the loops lie: outside or inside a closed line, left or right along an open one. This is the side whose bobbin thread is cut. | Always |
| `spacing` | length: 0.2 mm to 1.2 mm, step 0.01 mm | 0.4 mm | Density: The distance from one loop to the next. Smaller is fuller. | Always |
| `holdWidth` | length: 1.5 mm to 4 mm, step 0.1 mm | 2 mm | Holding edge: How wide the satin is that holds the loops. Half of it lies each side of the line. | Always |

### `buttonhole`: Buttonhole

Two narrow satins either side of a slit, with a bar at each end.

| Key | Value | Default | Label and hint | Applies |
|---|---|---|---|---|
| `width` | length: 1 mm to 5 mm, step 0.1 mm | 2 mm | Edge width: How wide the satin is on each side of the slit | Always |
| `gap` | length: 0.4 mm to 2 mm, step 0.1 mm | 0.8 mm | Slit: The bare fabric between the two satins, which is cut | Always |
| `bar` | length: 0.8 mm to 4 mm, step 0.1 mm | 1.5 mm | End bars: How long the bar is at each end of the slit | Always |
| `spacing` | length: 0.2 mm to 0.8 mm, step 0.01 mm | 0.4 mm | Density: The gap between stitches along one edge. Smaller is denser. | Always |

### `motif`: Motif run

A small shape repeated along the line.

| Key | Value | Default | Label and hint | Applies |
|---|---|---|---|---|
| `motif` | motif id: one of the ids under Motifs | `diamond` | Motif: The shape that is repeated | Always |
| `width` | length: 1.5 mm to 15 mm, step 0.1 mm | the chosen motif's own width (see Motifs): 3 mm with the first motif | Size: The length of one motif along the line | Always |
| `height` | length: 1 mm to 15 mm, step 0.1 mm | follows `width`, in the chosen motif's proportions: 3 mm with the first motif | Height: The height of one motif. It follows the size until you set it. | Always |
| `gap` | length: 0 mm to 15 mm, step 0.1 mm | half of `width`: 1.5 mm with the first motif | Gap: The line between one motif and the next, or the space between separate ones. It is half the size until you set it. | Always |
| `between` | choice: `trim` (Trim), `jump` (Jump) | `trim` | Between: Trim cuts the thread after each motif. Jump leaves it across the gap for you to cut by hand: quicker on the machine. A move over 6 mm is cut either way. | A drawing saved as separate motifs. Only when `motif` holds a drawing with `apart` set |

### `cross-stitch-walk`: Cross-stitch line

A row of crosses or stars along the line.

| Key | Value | Default | Label and hint | Applies |
|---|---|---|---|---|
| `shape` | choice: `cross` (Cross), `vertical-cross` (Upright cross), `star1` (Star), `star2` (Woven star) | `cross` | Shape | Always |
| `cell` | length: 1 mm to 8 mm, step 0.1 mm | 2 mm | Size: The side of one cross | Always |
| `passes` | whole number: 1 to 3, step 1 | 2 | Passes: How many times each bar of a cross is sewn | Always |

### `candlewick`: Candlewick knots

Woven knots along the line.

| Key | Value | Default | Label and hint | Applies |
|---|---|---|---|---|
| `size` | length: 1.2 mm to 6 mm, step 0.1 mm | 2.5 mm | Knot size | Always |
| `gap` | length: 0 mm to 15 mm, step 0.1 mm | 2.5 mm | Gap: The line between one knot and the next | Always |

### `french-knot`: French knots

Small round knots along the line.

| Key | Value | Default | Label and hint | Applies |
|---|---|---|---|---|
| `size` | length: 1 mm to 5 mm, step 0.1 mm | 2 mm | Knot size | Always |
| `gap` | length: 0 mm to 15 mm, step 0.1 mm | 3 mm | Gap: The line between one knot and the next | Always |

### `manual`: Manual stitches

The needle goes down at each point you placed, and nowhere else.

| Key | Value | Default | Label and hint | Applies |
|---|---|---|---|---|
| `triple` | toggle: `true` or `false` | `false` | Triple: There, back and there again, as a bean stitch: a bolder line | Always |

## Finishing settings (`finishing`)

Settings of the object that belong to neither its fill nor its outline.

### Underlay

| Key | Value | Default | Label and hint | Applies |
|---|---|---|---|---|
| `underlayLength` | length: 1 mm to 6 mm, step 0.1 mm | each underlay kind's own; the editor shows the edge run's: 2.5 mm on cotton | Underlay stitch: The stitch length of the underlay. Until you set it, each kind of underlay uses its own. | Underlay chosen by kind |
| `underlayInset` | length: 0 mm to 3 mm, step 0.1 mm | each underlay kind's own; the editor shows the edge run's: 0.3 mm on cotton | Underlay inset: How far inside the edge the underlay stays, so it does not show past the stitches over it. Until you set it, each kind uses its own. | Underlay chosen by kind |
| `underlaySpacing` | length: 0.5 mm to 6 mm, step 0.01 mm | 0.85 mm | Underlay row spacing: Distance between consecutive perpendicular underlay rows under a tatami fill. Larger values sew fewer rows. | A perpendicular underlay under a tatami fill |
| `doubleZigzag` | toggle: `true` or `false` | `false` | Zigzag: A second zigzag crosses the first: more lift and hold for a wide satin, on towels, knits and fleece | A zigzag underlay under a satin fill or a column |

### Ties

The default is the design's `sewing.ties`; `true` is shown, the value when the design ties.

| Key | Value | Default | Label and hint | Applies |
|---|---|---|---|---|
| `tieIn` | toggle: `true` or `false` | `true` | Tie in: A few tiny stitches wherever this object starts after a cut, before its underlay, so the thread does not pull out. Automatic follows the design's switch in the Export sheet, which starts on | Always |
| `tieOut` | toggle: `true` or `false` | `true` | Tie off: A few tiny stitches before each cut in this object and at its end, so the thread does not come undone. Automatic follows the design's switch in the Export sheet, which starts on | Always |

## Shared value lists

### Tatami patterns

The values of a tatami fill's `pattern`: where the needle points fall from row to row.

| Stored value | Label |
|---|---|
| `Tatami` | Tatami (standard) |
| `None` | Plain rows |
| `Brick` | Brick |
| `Snake` | Snake |
| `Waves` | Waves |
| `Waves 2` | Waves 2 |
| `Scales` | Scales |
| `Scales 2` | Scales 2 |
| `Corn Row 1` | Corn row 1 |
| `Corn Row 2` | Corn row 2 |
| `Diamond 1` | Diamond 1 |
| `Diamond 2` | Diamond 2 |
| `Diamond 3` | Diamond 3 |
| `Chevron` | Chevron |
| `Basket` | Basket |
| `Zig-Zag` | Zigzag |
| `Wicker` | Wicker |
| `Texture` | Texture |

### Gradient modes

The values of a tatami fill's `gradient`: how the row spacing changes across the shape.

| Stored value | Label |
|---|---|
| `none` | None |
| `linear` | Dense to open |
| `reverse-linear` | Open to dense |
| `sinusoidal` | Open in the middle |
| `inverse-sinusoidal` | Dense in the middle |

### Motifs

The values of `motif` in a motif fill and a motif run. An id a reader does not have sews as the first one, `diamond`.
The size is the motif as drawn, the default `width` and `height` of a new motif fill or run.

| Stored value | Name | Width | Height |
|---|---|---|---|
| `diamond` | Diamond | 3 mm | 3 mm |
| `square` | Square | 3 mm | 3 mm |
| `triangle` | Triangle | 3 mm | 2.6 mm |
| `zigzag` | Zigzag | 3 mm | 3 mm |
| `wave` | Wave | 4 mm | 1.9 mm |
| `scallop` | Scallop | 4 mm | 2 mm |
| `loop` | Loop | 4 mm | 3 mm |
| `cross` | Cross | 3 mm | 3 mm |
| `leaf` | Leaf | 4 mm | 1.92 mm |
| `star` | Star | 4 mm | 3.62 mm |
| `heart` | Heart | 4 mm | 3.15 mm |
| `squared` | Greek key | 4.3 mm | 4 mm |

## Defaults by fabric

Studio starts these settings from the design's fabric, `sewing.fabric`. Where that is absent or
unknown, the cotton values hold.

| Bag | Type | Key | cotton | denim | knit | organza | leather | pique | performance | fleece | beanie | terry | canvas | cap | nylon | felt | silk |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| `fillOptions` | `tatami` | `spacing` | 0.2 mm | 0.2 mm | 0.2 mm | 0.3 mm | 0.3 mm | 0.2 mm | 0.22 mm | 0.2 mm | 0.2 mm | 0.2 mm | 0.2 mm | 0.19 mm | 0.2 mm | 0.2 mm | 0.25 mm |
| `fillOptions` | `tatami` | `stitchLength` | 3.5 mm | 3 mm | 4 mm | 2.5 mm | 4 mm | 4 mm | 4 mm | 3.5 mm | 4 mm | 4 mm | 3.5 mm | 3.5 mm | 3 mm | 3.5 mm | 2.5 mm |
| `fillOptions` | `contour` | `spacing` | 0.4 mm | 0.4 mm | 0.4 mm | 0.6 mm | 0.6 mm | 0.4 mm | 0.44 mm | 0.4 mm | 0.4 mm | 0.4 mm | 0.4 mm | 0.38 mm | 0.4 mm | 0.4 mm | 0.5 mm |
| `fillOptions` | `contour` | `stitchLength` | 3.5 mm | 3 mm | 4 mm | 2.5 mm | 4 mm | 4 mm | 4 mm | 3.5 mm | 4 mm | 4 mm | 3.5 mm | 3.5 mm | 3 mm | 3.5 mm | 2.5 mm |
| `fillOptions` | `radial` | `spacing` | 0.4 mm | 0.4 mm | 0.4 mm | 0.6 mm | 0.6 mm | 0.4 mm | 0.44 mm | 0.4 mm | 0.4 mm | 0.4 mm | 0.4 mm | 0.38 mm | 0.4 mm | 0.4 mm | 0.5 mm |
| `fillOptions` | `auto-column` | `spacing` | 0.4 mm | 0.4 mm | 0.4 mm | 0.45 mm | 0.5 mm | 0.4 mm | 0.44 mm | 0.4 mm | 0.4 mm | 0.4 mm | 0.4 mm | 0.38 mm | 0.4 mm | 0.4 mm | 0.45 mm |
| `fillOptions` | `satin-column` | `spacing` | 0.4 mm | 0.4 mm | 0.4 mm | 0.45 mm | 0.5 mm | 0.4 mm | 0.44 mm | 0.4 mm | 0.4 mm | 0.4 mm | 0.4 mm | 0.38 mm | 0.4 mm | 0.4 mm | 0.45 mm |
| `strokeOptions` | `satin` | `width` | 3.5 mm | 3.5 mm | 2.8 mm | 2.1 mm | 3.5 mm | 2.8 mm | 2.8 mm | 3.5 mm | 2.8 mm | 3.5 mm | 3.5 mm | 3.5 mm | 3.5 mm | 3.5 mm | 3.5 mm |
| `strokeOptions` | `satin` | `spacing` | 0.2 mm | 0.2 mm | 0.2 mm | 0.225 mm | 0.25 mm | 0.2 mm | 0.22 mm | 0.2 mm | 0.2 mm | 0.2 mm | 0.2 mm | 0.19 mm | 0.2 mm | 0.2 mm | 0.225 mm |
| `finishing` | any | `underlayLength` | 2.5 mm | 2.5 mm | 2.5 mm | 3 mm | 3.5 mm | 2.5 mm | 2.5 mm | 2.5 mm | 2.5 mm | 2.5 mm | 2.5 mm | 2.5 mm | 2.5 mm | 2.5 mm | 3 mm |
| `finishing` | any | `underlayInset` | 0.3 mm | 0.3 mm | 0.4 mm | 0.3 mm | 0.3 mm | 0.4 mm | 0.4 mm | 0.3 mm | 0.4 mm | 0.3 mm | 0.3 mm | 0.3 mm | 0.3 mm | 0.3 mm | 0.3 mm |
