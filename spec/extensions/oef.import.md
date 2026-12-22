# Extension `oef.import`

| | |
|---|---|
| Namespace | `oef.import` |
| Owner | published with this specification |
| Status | experimental, version 1 |
| Required to sew | no: never listed in `extensionsRequired` |

## Purpose

Records how a stitch font ([SPEC §9.5](../SPEC.md#95-stitch-glyphs)) was
assembled from an alphabet sold as **one machine file per letter** (a folder
per size, `A.dst`, `Au.dst`, `question.pes`, …). Such files carry no
character, case, shared baseline or spacing: the importer infers them from the
names and the stitches. This extension keeps the evidence so a person or a
later tool can check, correct or redo each decision.

The generic content of the font is complete without it: every glyph's stitch
sets are already on the baseline, at the measured `stitchSizes`, with their
estimated side bearings in their advances. A reader that ignores the extension
sews and sets the font exactly as it would with it.

## Where it appears

- `font.json` → `extensions["oef.import"]`: decisions about the whole
  font.
- each glyph → `extensions["oef.import"]`: where each of its stitch
  sets came from and how it was placed.

It is **not** bound data ([SPEC §7.3](../SPEC.md#73-rules)): it describes the
import, not the current glyphs. After an edit it may be stale; editors keep it
or drop it.

## Font members

| Member | Type | Meaning |
|---|---|---|
| `version` | integer | `1` |
| `source` | string | `"stitch-files"` |
| `formatOrder` | string[] | format preference used, best first (lower-case extensions) |
| `case` | object | `mode` (`auto`, `as-named`, `upper`, `lower`), `result` (`upper`, `lower`, `both`, `none`), `classes` (sets of files that differ only by a name suffix or name case: `key`, `description`, `case`, `letters`), `evidence` (sentences with the measurements that decided it) |
| `sizes` | object[] | one per `stitchSizes` entry: `id`; `labels` (as written in folder or file names, e.g. `"15inch"`); `labelReading` (how the label was read, e.g. decimal point restored); `nominal` (`value`, `unit` `in`/`mm`/`cm`, `mm`) or null; `referenceHeight` and `referenceLine` (`capHeight`, `ascender`, `xHeight`, `digitHeight`, `median`); `lines` (measured `xHeight`, `ascender`, `capHeight`, `descender`, `iDot`, `digitHeight`, `period`, `colon`, and `sources`, the glyphs each was measured over); `labelMatch` (`line`, `measured`, `ratio` measured ÷ nominal); `baseline` (`reconstructed`, or `file-origin` when the files already shared one); `joinLine` (script fonts: median `exit` height of the regular lower-case letters above the baseline, its `spread`, and `glyphs`) or null; `glyphs`; `formats` (files used per format); `missing` (characters other sizes have) |
| `colors` | object | `layers`: per colour layer `id`, `color`, `votes` (source colour → number of glyph files) and `invented` (true when no file carried colours); `invented` overall |
| `estimates` | string[] | values that were estimated, not measured (spacing; invented colours) |
| `spacing` | object | how the font was spaced, since letter files carry no spacing: `model` (the estimate's name and version, e.g. `stitch-file-spacing/1`, or `fixed` when estimation was off); `style` (`print`, or `script` when the lower-case letters leave their right edge at a shared join height) and `styleEvidence` (the measurements, in words); `letter`, `word`, `line`: each `value` (as written to `spacing`, fraction of the size), `source` (`estimated`, `option` when the importer was given it, `fixed`) and `method` (how, in words); `bearings` (how side bearings were set); `sizes`: per stitch size `id`, `gap` (the gap between letters' ink put into the side bearings, document units), `gapFraction` (the same as a fraction of the size) and, for scripts, `exitInset` (median distance from the regular lower-case letters' last stitch to their right edge); `heldOutError` (`gap`, `word`: mean absolute error of the estimate on fonts with known spacing held out of its calibration, fraction of the size; absent for values given or fixed) |
| `skipped` | object[] | files not used, with `path`, `reason` and `detail`. Reasons: `refused-by-policy` (never read: [SPEC §11.1](../SPEC.md#111-reading-sources)), `not-a-stitch-file`, `unsupported-format`, `excluded-format`, `unrecognised-name`, `unreadable`, `no-stitches`, `duplicate`, `mapping-skip`, `space` |
| `ignored` | object | sidecars, images, documents and system files not read: extension → count |
| `otherFormats` | object | files of a letter not used because a preferred format was: extension → count |
| `disagreements` | object[] | where formats of one letter measured differently: `char`, `size`, `chosen`, `other`, `differences` |

## Glyph members

| Member | Type | Meaning |
|---|---|---|
| `case` | string | how a letter's case was decided: `data` (stitches), `hint` (a word, folder or code point in the name), `name` (the name as written), `mapping`, `forced` |
| `sets` | object | keyed by stitch size id. Each: `file` (source path), `format`, `rule`, `detail` (the reason, with the numbers), `baselineY` (the baseline's y in the source file, document units, y down), `offset` (`[dx, dy]` added to the file's coordinates), `lsb` and `rsb` (the estimated side bearings: the ink starts `lsb` after the origin and ends `rsb` before the advance; negative overlaps the neighbour), and `notes` (clean-up applied, e.g. a lead-in from the file origin replaced by a jump) |

Placement `rule` values: `baseline` (lowest stitch on the baseline),
`top-at-x-height`, `top-at-cap-height`, `top-at-ascender`, `top-at-i-dot`,
`bottom-at-descender`, `center-x-height`, `hang-from-cap-height`,
`top-at-period` (comma), `comma-estimate`, `top-at-colon` (semicolon),
`below-baseline`, `bracket`, `file-origin`, `mapping`.

## Digest

The importer's `imported` provenance entries
([SPEC §3.1](../SPEC.md#31-provenance)) give one `from` per source format.
Its `sha256` covers several files: it is the SHA-256 of the UTF-8 text made
of one line `<sha256 of the file>  <path>\n` per file used, sorted by path
(the format of a `sha256sum` manifest).

## Stability

Experimental. Members may be added in later versions; `version` changes when
a member's meaning does. Programs must not rely on the extension to sew.
