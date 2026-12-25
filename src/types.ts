/**
 * Open Embroidery Format (OEF) 0.1 — the in-memory shape of a package.
 *
 * These types mirror `spec/SPEC.md` section by section. When the two
 * disagree, the spec wins and this file is the bug. The JSON parts of a
 * package (`manifest.json`, `metadata.json`, `design.json`, `font.json`) are
 * exactly these objects serialised with `JSON.stringify`.
 *
 * Conventions used throughout (SPEC.md §4):
 * - Every length is in document units: `mm = value / unitsPerMm`.
 * - x grows to the right and y grows DOWN (as in SVG).
 * - Angles are degrees, measured from +x towards +y.
 * - Unknown members must be preserved by editors, so every object type is
 *   open (`[key: string]: unknown` is not declared, but readers keep what
 *   they do not understand; see `OefExtensible`).
 */

// ─── Identification ────────────────────────────────────────────────────────

/** The format version this package implements (SPEC.md §2.5). */
export const OEF_VERSION = '0.1' as const;

/** Media types, also the exact content of the `mimetype` entry (SPEC.md §2.2). */
export const OEF_MEDIA_TYPE = {
    design: 'application/vnd.oef.design+zip',
    font: 'application/vnd.oef.font+zip',
} as const;

/** File extensions, without the dot. */
export const OEF_EXTENSION = {
    design: 'oed',
    font: 'oef',
} as const;

/** The document part each package type carries (SPEC.md §2.3). */
export const OEF_DOCUMENT_PATH = {
    design: 'design.json',
    font: 'font.json',
} as const;

export type OefPackageType = 'design' | 'font';

// ─── Shared scalars ────────────────────────────────────────────────────────

/** A length in document units (`mm = value / unitsPerMm`). */
export type Length = number;

/** Degrees, measured from +x towards +y (clockwise on screen, since y is down). */
export type Degrees = number;

/** `[x, y]` in document units. */
export type Point = [number, number];

/** `[minX, minY, maxX, maxY]` in document units. */
export type Box = [number, number, number, number];

/**
 * Path data: the subset of SVG path syntax in SPEC.md §4.4. Absolute `M`,
 * `L`, `C`, `Q` and `Z` only, with the command letter repeated for every
 * segment, e.g. `"M 0 0 L 100 0 C 120 0 140 20 140 40 Z"`.
 */
export type PathData = string;

/** An affine transform `[a, b, c, d, e, f]` in SVG matrix order (SPEC.md §4.3). */
export type Transform = [number, number, number, number, number, number];

/** `"sha256:"` followed by 64 lowercase hex digits (SPEC.md §4.8). */
export type Digest = string;

/** RFC 3339 date-time, e.g. `"2026-11-04T18:30:00Z"`. */
export type DateTime = string;

/**
 * Extension data keyed by namespace (SPEC.md §7), e.g.
 * `{ "oef.import": { ... } }`.
 */
export type ExtensionMap = Record<string, unknown>;

/** Anything that may carry extension data. */
export interface OefExtensible {
    extensions?: ExtensionMap;
}

// ─── Manifest (SPEC.md §2.4) ───────────────────────────────────────────────

export interface OefManifest {
    /** Format version, `"<major>.<minor>"`. */
    oef: string;
    type: OefPackageType;
    /** Path of the document part: `design.json` or `font.json`. */
    document: string;
    generator: OefTool;
    created?: DateTime;
    modified?: DateTime;
    /** Every entry other than `mimetype` and `manifest.json`. */
    parts: OefPartEntry[];
    /** Extension namespaces used anywhere in the package. */
    extensionsUsed?: string[];
    /** Namespaces a reader must understand to sew the package correctly. */
    extensionsRequired?: string[];
}

export interface OefTool {
    name: string;
    version?: string;
    url?: string;
}

export type OefPartRole = 'document' | 'metadata' | 'thumbnail' | 'preview' | 'asset' | 'stitches' | 'geometry' | 'extension';

export interface OefPartEntry {
    path: string;
    mediaType: string;
    /** A known role, or one from a later version (kept, SPEC.md §2.4). */
    role: OefPartRole | (string & {});
    /** Namespace, when `role` is `"extension"`. */
    namespace?: string;
}

// ─── Metadata (SPEC.md §3) ─────────────────────────────────────────────────

export interface OefMetadata extends OefExtensible {
    title?: string;
    description?: string;
    keywords?: string[];
    language?: string;
    authors?: OefAuthor[];
    copyright?: string;
    license?: OefLicense;
    permissions?: OefPermissions;
    provenance?: OefProvenanceEntry[];
    source?: { url?: string; sku?: string; name?: string };
}

export interface OefAuthor {
    name: string;
    role?: 'designer' | 'digitizer' | 'publisher' | 'contributor' | string;
    url?: string;
    email?: string;
}

export interface OefLicense {
    /** SPDX licence id or expression, e.g. `"CC-BY-4.0"`. */
    spdx?: string;
    /** A licence with no SPDX id (most commercial font EULAs). */
    name?: string;
    url?: string;
    text?: string;
}

/**
 * Advisory permissions, for display and policy. OEF does not enforce them
 * (there is no DRM in OEF, SPEC.md §2.6). `null` or absent means unknown.
 */
export interface OefPermissions {
    commercialUse?: boolean | null;
    modification?: boolean | null;
    conversion?: boolean | null;
    redistribution?: boolean | null;
    notes?: string;
}

export interface OefProvenanceEntry {
    action: 'created' | 'imported' | 'converted' | 'edited' | string;
    date?: DateTime;
    tool?: OefTool;
    /** The file this package (or part of it) came from. */
    from?: OefSourceFile;
    notes?: string;
}

export interface OefSourceFile {
    /** Source format id: the lower-case extension, e.g. `"bx"`, `"pes"`. */
    format: string;
    name?: string;
    size?: number;
    sha256?: string;
}

// ─── Threads (SPEC.md §4.6) ────────────────────────────────────────────────

export interface OefThread extends OefExtensible {
    /** Unique within the document. */
    id: string;
    /** sRGB, `#RRGGBB`. */
    color: string;
    name?: string;
    brand?: string;
    /** Product line, e.g. `"Classic"`, `"Polyneon"`. */
    line?: string;
    /** Catalogue number, e.g. `"1147"`. */
    code?: string;
    /** Thread weight (40 for 40 wt). */
    weight?: number;
    material?: 'polyester' | 'rayon' | 'cotton' | 'metallic' | 'silk' | 'wool' | string;
    /** Needle to load it on (1-based), for multi-needle machines. */
    needle?: number;
}

// ─── Stitch programs (SPEC.md §5) ──────────────────────────────────────────

export interface OefStitchProgram extends OefExtensible {
    ops: OefStitchOp[];
    /** Who generated these stitches. */
    generator?: OefTool;
    /**
     * Digest of what the stitches were generated from (SPEC.md §4.8). When
     * it no longer matches, the program is stale.
     */
    sourceDigest?: Digest;
}

/**
 * Where a packed program's ops are (SPEC.md §5.5): `length` bytes at
 * `offset` in the part `part` (role `stitches`, normally `stitches.bin`).
 */
export interface OefPackedRef {
    part: string;
    offset: number;
    length: number;
}

/**
 * A stitch program as stored packed in a JSON part: `packed` in place of
 * `ops`. Only found in a package's bytes: `readOefPackage` expands packed
 * programs to `OefStitchProgram`, and `writeOefPackage` packs them.
 */
export type OefPackedStitchProgram = Omit<OefStitchProgram, 'ops'> & { packed: OefPackedRef };

export type OefStitchOp =
    | OefColorOp
    | OefStitchRunOp
    | OefJumpOp
    | OefTrimOp
    | OefStopOp
    | OefSequinOp;

/**
 * An op this version does not define (SPEC.md §5.1): readers ignore it and
 * editors keep it. Kept out of `OefStitchOp` so `switch (op.op)` narrows.
 */
export interface OefUnknownOp {
    op: string;
    [key: string]: unknown;
}

/** Any op a program may hold, known or not. */
export type OefAnyStitchOp = OefStitchOp | OefUnknownOp;

/** Change to a thread (a colour change on the machine). */
export interface OefColorOp {
    op: 'color';
    /** A thread id (in a font: a colour layer id). */
    thread: string;
}

/** Needle penetrations `[x0, y0, x1, y1, ...]`, sewn in order. */
export interface OefStitchRunOp {
    op: 'stitch';
    xy: number[];
    /**
     * The appliqué role of these penetrations (SPEC.md §5.1): the placement
     * line, the tack-down, or the cover. Absent: ordinary thread.
     */
    applique?: OefAppliqueRole;
}

/** What an appliqué stitch run does (SPEC.md §5.1). */
export type OefAppliqueRole = 'placement' | 'tackdown' | 'cover';

/** Needle-up moves through `[x0, y0, ...]`. */
export interface OefJumpOp {
    op: 'jump';
    xy: number[];
}

export interface OefTrimOp {
    op: 'trim';
}

export type OefStopReason =
    | 'applique-placement'
    | 'applique-trim'
    | 'foam'
    | 'operator'
    | string;

export interface OefStopOp {
    op: 'stop';
    reason?: OefStopReason;
    message?: string;
}

/** Penetrate and drop a sequin at each point. */
export interface OefSequinOp {
    op: 'sequin';
    xy: number[];
    /** Sequin diameter, document units. */
    size?: Length;
}

// ─── Stitch parameters shared by objects (SPEC.md §6.2) ────────────────────

export type OefUnderlayType = 'center' | 'edge' | 'zigzag' | 'tatami';

export interface OefUnderlay {
    type: OefUnderlayType;
    /** Distance in from the object's edge. */
    inset?: Length;
    /** Row or zigzag spacing. */
    spacing?: Length;
    stitchLength?: Length;
    /** Tatami underlay row angle. Absolute, in the object's local frame. */
    angle?: Degrees;
}

/** Pull compensation: widening along the stitch direction (SPEC.md §6.2.2). */
export interface OefCompensation {
    /** Added to each side. */
    absolute?: Length;
    /** Percent of the column width added in total. */
    percent?: number;
    /** Per-side overrides, replacing the totals for that side. */
    left?: { absolute?: Length; percent?: number };
    right?: { absolute?: Length; percent?: number };
}

export interface OefTie {
    type: 'none' | 'lock' | 'backtack';
    length?: Length;
    count?: number;
}

// ─── Objects (SPEC.md §6) ──────────────────────────────────────────────────

export type OefObjectType =
    | 'run'
    | 'satin'
    | 'fill'
    | 'applique'
    | 'lettering'
    | 'stitches'
    | 'group';

export interface OefObjectBase extends OefExtensible {
    /** Unique within the document (within the glyph, in a font). */
    id: string;
    type: string;
    name?: string;
    /** Thread id (a colour layer id in a font). */
    thread?: string;
    hidden?: boolean;
    locked?: boolean;
    transform?: Transform;
    entry?: Point;
    exit?: Point;
    tieIn?: OefTie;
    tieOut?: OefTie;
    /** Trim after this object even if the next object is close. */
    trimAfter?: boolean;
    /** Machine stop before this object. */
    stopBefore?: boolean;
    underlay?: OefUnderlay[];
    compensation?: OefCompensation;
    /** Cached stitches (SPEC.md §5.4). Required for `type: "stitches"`. */
    stitches?: OefStitchProgram;
}

export type OefRunStyle = 'running' | 'bean' | 'manual' | 'motif';

export interface OefMotif {
    /** One repeat, in its own frame; scaled to width x height. */
    path: PathData;
    width: Length;
    height: Length;
    gap?: Length;
}

export interface OefRunObject extends OefObjectBase {
    type: 'run';
    path: PathData;
    params?: {
        style?: OefRunStyle;
        stitchLength?: Length;
        /** Passes (running) or strokes per stitch (bean). Odd. Default 1. */
        repeats?: number;
        motif?: OefMotif;
    };
}

export interface OefSatinObject extends OefObjectBase {
    type: 'satin';
    /** Two open paths, running the same way: the column's edges. */
    rails?: [PathData, PathData];
    /** Direction lines `[x1, y1, x2, y2]` from rail 0 to rail 1, in order. */
    rungs?: [number, number, number, number][];
    /** Alternative to rails: a centre line and a width. */
    centerline?: PathData;
    width?: Length;
    params?: {
        /** Distance between successive penetrations along a rail. */
        spacing?: Length;
        /** Split stitches longer than this. */
        split?: { maxLength: Length; mode?: 'staggered' | 'random' };
        shortStitching?: boolean;
    };
}

export type OefFillPattern = 'tatami' | 'contour' | 'spiral' | 'radial' | 'stipple' | 'motif';

export interface OefFillObject extends OefObjectBase {
    type: 'fill';
    /** One or more closed subpaths: outline and holes. */
    shape: PathData;
    fillRule?: 'evenodd' | 'nonzero';
    params?: {
        pattern?: OefFillPattern;
        angle?: Degrees;
        /** Row spacing. */
        spacing?: Length;
        stitchLength?: Length;
        /** Fraction of a stitch length each row shifts by (0..1). */
        rowOffset?: number;
        minStitchLength?: Length;
        /** Row spacing varying across the shape. */
        gradient?: { from: Length; to: Length; angle?: Degrees };
        motif?: OefMotif;
    };
}

export interface OefAppliqueObject extends OefObjectBase {
    type: 'applique';
    /** Closed outline of the fabric piece. */
    shape: PathData;
    params?: {
        placement?: { stitchLength?: Length } | false;
        tackDown?: { style?: 'running' | 'zigzag' | 'e-stitch'; width?: Length; spacing?: Length; inset?: Length } | false;
        cover?: { style?: 'satin' | 'e-stitch' | 'bean'; width?: Length; spacing?: Length } | false;
        /** Where the machine stops. Default `"placement"`: after the placement line and after tack-down. */
        stops?: 'placement' | 'none';
    };
}

export type OefLayoutKind = 'line' | 'arc' | 'path';

export interface OefLetteringLayout {
    /** Default `line`. */
    kind?: OefLayoutKind;
    /** `start` | `center` | `end` of the baseline relative to `origin`. */
    align?: 'start' | 'center' | 'end';
    /** Baseline anchor point. Default `[0, 0]`. */
    origin?: Point;
    /** Baseline angle (kind `line`). */
    angle?: Degrees;
    /** Arc radius; positive sets text on the outside (top) of the circle. */
    radius?: Length;
    /** Baseline path (kind `path`). */
    path?: PathData;
    /** Added to the font's letter spacing, as a fraction of `size`. */
    letterSpacing?: number;
    /** Overrides the font's word spacing, as a fraction of `size`. */
    wordSpacing?: number;
    /** Overrides the font's line spacing, as a fraction of `size`. */
    lineSpacing?: number;
    /** Apply the font's kerning. Default true. */
    kerning?: boolean;
}

export interface OefFontReference {
    family: string;
    style?: string;
    /** Where to get it: a URL, or a package-relative `assets/` path. */
    uri?: string;
    /** Digest of the `.oef` file's bytes, to pin an exact version. */
    digest?: Digest;
}

export interface OefLetterOverride {
    /** Index into the text, in Unicode code points. */
    index: number;
    offset?: Point;
    rotate?: Degrees;
    scale?: number;
    thread?: string;
}

export interface OefLetteringObject extends OefObjectBase {
    type: 'lettering';
    text: string;
    font: OefFontReference;
    /** The letter height: the font's `metrics.referenceHeight` is set to this. */
    size: Length;
    layout?: OefLetteringLayout;
    letters?: OefLetterOverride[];
    /** Font colour layer id -> design thread id. */
    layerThreads?: Record<string, string>;
    /** Overrides for the font's default stitch parameters. */
    defaults?: OefObjectDefaults;
}

/** A block of stitches with no generating parameters (e.g. from a DST). */
export interface OefStitchesObject extends OefObjectBase {
    type: 'stitches';
    stitches: OefStitchProgram;
}

export interface OefGroupObject extends OefObjectBase {
    type: 'group';
    children: OefObject[];
}

/** An object of a type this reader does not know. Preserve it. */
export interface OefUnknownObject extends OefObjectBase {
    [key: string]: unknown;
}

export type OefObject =
    | OefRunObject
    | OefSatinObject
    | OefFillObject
    | OefAppliqueObject
    | OefLetteringObject
    | OefStitchesObject
    | OefGroupObject;

/** Any object a document may hold, known type or not. Kept out of `OefObject` so `switch (o.type)` narrows. */
export type OefAnyObject = OefObject | OefUnknownObject;

/** Default parameters by object type (SPEC.md §6.9). */
export interface OefObjectDefaults {
    run?: OefRunObject['params'];
    satin?: OefSatinObject['params'] & { underlay?: OefUnderlay[]; compensation?: OefCompensation };
    fill?: OefFillObject['params'] & { underlay?: OefUnderlay[]; compensation?: OefCompensation };
    applique?: OefAppliqueObject['params'];
    tieIn?: OefTie;
    tieOut?: OefTie;
}

// ─── Design document: design.json (SPEC.md §8) ─────────────────────────────

export interface OefHoop {
    /** Vendor/model id, e.g. `"brother/sa-5x7"`. Free text in 0.1. */
    id?: string;
    name?: string;
    width: Length;
    height: Length;
    shape?: 'rectangle' | 'oval' | 'circle' | 'other';
    rotation?: Degrees;
}

export interface OefMachineSettings {
    maxStitchLength?: Length;
    minStitchLength?: Length;
    /** Jumps longer than this are trimmed. */
    trimJumpLength?: Length;
    needles?: number;
}

export interface OefDesignDocument extends OefExtensible {
    unitsPerMm: number;
    hoop?: OefHoop;
    /** Advisory extent of the design. */
    bounds?: Box;
    fabric?: { type?: 'woven' | 'knit' | 'terry' | 'fleece' | 'leather' | 'cap' | 'other' | string; name?: string; notes?: string };
    stabilizer?: { type?: 'cutaway' | 'tearaway' | 'washaway' | 'heat-away' | 'none' | 'other' | string; name?: string };
    machine?: OefMachineSettings;
    threads: OefThread[];
    defaults?: OefObjectDefaults;
    /** Sew order. */
    objects: OefObject[];
    /** Optional whole-design stitches, as sent to the machine (SPEC.md §8.3). */
    stitches?: OefStitchProgram;
}

// ─── Font document: font.json (SPEC.md §9) ─────────────────────────────────

export type OefFontKind = 'object' | 'stitch' | 'hybrid';

export interface OefFontMetrics {
    /**
     * The height a lettering `size` sets: by default the cap height. Object
     * glyph geometry is drawn at this height.
     */
    referenceHeight: Length;
    capHeight?: Length;
    xHeight?: Length;
    /** Distance above the baseline (positive). */
    ascender?: Length;
    /** Distance below the baseline (positive). */
    descender?: Length;
    lineGap?: Length;
}

export interface OefFontSpacing {
    /** Gap between advance boxes, as a fraction of the size. */
    letter?: number;
    /** Width of a space, as a fraction of the size. */
    word?: number;
    /** Baseline to baseline, as a fraction of the size. */
    line?: number;
}

export interface OefStitchSize {
    id: string;
    /** The reference height this stitch set was digitized at. */
    height: Length;
    label?: string;
    /** Allowed scale factors `[min, max]`. Default `[0.9, 1.1]`. */
    scaleRange?: [number, number];
}

export interface OefSizeOverride {
    /** Applies to sizes at or below this reference height. */
    maxSize: Length;
    defaults: OefObjectDefaults;
}

export type OefGlyphFormKind =
    | 'monogram-left'
    | 'monogram-middle'
    | 'monogram-right'
    | 'initial'
    | 'medial'
    | 'final'
    | 'isolated'
    | 'alternate'
    | string;

export interface OefGlyphStitchSet extends OefExtensible {
    /** An `OefStitchSize.id`. */
    size: string;
    /** Advance width at that size. */
    advance: Length;
    bounds?: Box;
    entry?: Point;
    exit?: Point;
    program: OefStitchProgram;
}

export interface OefGlyph extends OefExtensible {
    /** Unique within the font. */
    id: string;
    /** Code points that map to this glyph. Empty for an alternate form. */
    unicode: number[];
    name?: string;
    /** This glyph is a positional or alternate form of another. */
    form?: { of: string; kind: OefGlyphFormKind };
    /** Index of the glyph's drawing in `font.lettering.designs` (SPEC.md §9.9). */
    design?: number;
    /** Advance at `metrics.referenceHeight` (object glyphs). */
    advance?: Length;
    bounds?: Box;
    entry?: Point;
    exit?: Point;
    /** Object glyph: geometry at `metrics.referenceHeight`, origin baseline-left. */
    objects?: OefObject[];
    /** Stitch glyph: one set per digitized size. */
    stitches?: OefGlyphStitchSet[];
}

export type OefKerningPair = [left: string, right: string, value: Length];

export interface OefFontDocument extends OefExtensible {
    unitsPerMm: number;
    family: string;
    style?: string;
    fullName?: string;
    version?: string;
    kind: OefFontKind;
    metrics: OefFontMetrics;
    /** Recommended letter heights. */
    sizes?: { min?: Length; max?: Length; recommended?: Length };
    stitchSizes?: OefStitchSize[];
    spacing?: OefFontSpacing;
    /** Colour layers with their default threads. */
    threads: OefThread[];
    defaults?: OefObjectDefaults;
    sizeOverrides?: OefSizeOverride[];
    /** Glyph ids and values at `metrics.referenceHeight`. */
    kerning?: { pairs: OefKerningPair[] };
    /** Script fonts: join a glyph's exit to the next glyph's entry. */
    joins?: { type: 'none' | 'run' | 'touch'; stitchLength?: Length };
    /** When a character has no glyph, use its other case's glyph. */
    fallbacks?: { case?: boolean };
    /**
     * A font converted from a source with its own drawing model (SPEC.md §9.9): the source's
     * lettering settings and every drawing (`designs`), in OEF terms and complete, so a reader that
     * implements the model sews the font exactly as the source program does. Glyphs name their
     * drawing (`design`); `objects` and stitch sets stay the portable form for other readers.
     */
    lettering?: OefFontLettering;
    glyphs: OefGlyph[];
}

/** `font.lettering` (SPEC.md §9.9). */
export interface OefFontLettering {
    /** The drawing model the members follow: `bx` (Embrilliance BX fonts, SPEC.md Appendix E). */
    model: string;
    /** Every drawing in the source's own order; a glyph's `design` is an index into it. */
    designs: Array<{ objects: Array<Record<string, unknown>>; [member: string]: unknown }>;
    /** The part holding the drawings' packed point lists (role `geometry`). */
    geometryPart?: string;
    [member: string]: unknown;
}

// ─── Packages ──────────────────────────────────────────────────────────────

/** A binary part other than the JSON parts (thumbnail, preview, asset, extension data). */
export interface OefBinaryPart {
    path: string;
    mediaType: string;
    /** A known role, or one from a later version (kept, SPEC.md §2.4). */
    role: Exclude<OefPartRole, 'document' | 'metadata'> | (string & {});
    namespace?: string;
    data: Uint8Array;
}

interface OefPackageBase {
    manifest: OefManifest;
    metadata: OefMetadata;
    /**
     * Every part other than mimetype, manifest, metadata and the document.
     * The `stitches` parts packed programs were read from are not here: their
     * programs are expanded into the document (SPEC.md §5.5), and the writer
     * packs them again.
     */
    parts: OefBinaryPart[];
}

export interface OefDesignPackage extends OefPackageBase {
    type: 'design';
    document: OefDesignDocument;
}

export interface OefFontPackage extends OefPackageBase {
    type: 'font';
    document: OefFontDocument;
}

export type OefPackage = OefDesignPackage | OefFontPackage;
