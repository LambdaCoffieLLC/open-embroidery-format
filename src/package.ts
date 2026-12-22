/**
 * Reading and writing OEF packages (SPEC.md §2, §10).
 *
 * Reading keeps everything it does not understand (unknown members, object
 * types, ops and parts) so that `writeOefPackage(readOefPackage(bytes))`
 * loses nothing. Writing regenerates the manifest's `parts` and
 * `extensionsUsed` from the package's content, so they cannot drift.
 */

import {
    OEF_DOCUMENT_PATH,
    OEF_MEDIA_TYPE,
    OEF_VERSION,
    type DateTime,
    type OefBinaryPart,
    type OefDesignDocument,
    type OefDesignPackage,
    type OefFontDocument,
    type OefFontPackage,
    type OefManifest,
    type OefMetadata,
    type OefPackage,
    type OefPackageType,
    type OefPartEntry,
    type OefTool,
} from './types.js';
import { OefError, coreError, coreNumber, coreResult, coreTakes } from './errors.js';
import { collectExtensionsUsed, namespaceFromPath } from './extensions.js';
import { isPlainJson, isWellFormed } from './jcs.js';
import { oefCore, oefCoreWants } from './backend.js';
import { assertDocumentShape } from './shape.js';
import {
    DEFAULT_PACK_MIN_POINTS,
    PACKED_STITCHES_MEDIA_TYPE,
    PACKED_STITCHES_PATH,
    PACKED_STITCHES_ROLE,
    decodePackedOps,
    mapStitchPrograms,
    packDocument,
    replaceProgramMember,
    threadIds,
} from './packed.js';
import { decodeText, encodeText, utf8Decode, utf8Encode } from './utf8.js';
import { validatePackage, type OefIssue } from './validate.js';
import { ZipError, ZipReader, writeZip, zipLimitArguments, type ZipCompression, type ZipReadOptions, type ZipWriteEntry } from './zip.js';

/** The generator written by default: this library. */
export const OEF_LIBRARY_GENERATOR: OefTool = { name: '@threadready/oef', version: '0.1.0' };

export { OefError };

/** Raised by `readOefPackage(..., { validate: true })` when the package has errors. */
export class OefValidationError extends OefError {
    constructor(readonly issues: OefIssue[]) {
        const errors = issues.filter((i) => i.severity === 'error');
        const shown = errors.slice(0, 5).map((i) => `${i.part ? `${i.part}#` : ''}${i.path || '/'}: ${i.message}`);
        super(`Package has ${errors.length} error(s): ${shown.join('; ')}${errors.length > 5 ? '; …' : ''}`);
        this.name = 'OefValidationError';
    }
}

const MANIFEST_PATH = 'manifest.json';
const METADATA_PATH = 'metadata.json';
const MIMETYPE_PATH = 'mimetype';
const JSON_MEDIA_TYPE = 'application/json';

// ── Creating ─────────────────────────────────────────────────────────

export interface OefPackageInit {
    metadata?: OefMetadata;
    /** Binary parts: thumbnail, previews, assets, extension parts. */
    parts?: OefBinaryPart[];
    /** Written as `manifest.generator`. Default: this library. */
    generator?: OefTool;
    /** `manifest.created`. Default: now. `null` leaves it out. */
    created?: DateTime | null;
    /** `manifest.modified`. Default: `created`. `null` leaves it out. */
    modified?: DateTime | null;
    /** `manifest.extensionsRequired`. Default: none (and SHOULD stay so, SPEC.md §2.4). */
    extensionsRequired?: string[];
}

/** A design package around `document`, with a manifest that matches its content. */
export function createDesignPackage(document: OefDesignDocument, init: OefPackageInit = {}): OefDesignPackage {
    return createPackage('design', document, init) as OefDesignPackage;
}

/** A font package around `document`, with a manifest that matches its content. */
export function createFontPackage(document: OefFontDocument, init: OefPackageInit = {}): OefFontPackage {
    return createPackage('font', document, init) as OefFontPackage;
}

function createPackage(type: OefPackageType, document: OefDesignDocument | OefFontDocument, init: OefPackageInit): OefPackage {
    const created = init.created === undefined ? nowRfc3339() : init.created;
    const modified = init.modified === undefined ? created : init.modified;
    const manifest = {
        oef: OEF_VERSION,
        type,
        document: OEF_DOCUMENT_PATH[type],
        generator: init.generator ?? OEF_LIBRARY_GENERATOR,
    } as OefManifest;
    if (created !== null) manifest.created = created;
    if (modified !== null) manifest.modified = modified;
    manifest.parts = [];
    if (init.extensionsRequired) manifest.extensionsRequired = [...init.extensionsRequired];
    const pkg = {
        type,
        manifest,
        metadata: init.metadata ?? {},
        document,
        parts: init.parts ? [...init.parts] : [],
    } as OefPackage;
    pkg.manifest = refreshManifest(pkg);
    return pkg;
}

function nowRfc3339(): DateTime {
    return new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
}

// ── Manifest ─────────────────────────────────────────────────────────

/**
 * The package's manifest with `parts` and `extensionsUsed` regenerated from
 * its content. Every other member is kept, including unknown ones, and each
 * part entry keeps any unknown members it had.
 */
export function refreshManifest(pkg: OefPackage): OefManifest {
    const previous = new Map<string, OefPartEntry>();
    for (const entry of Array.isArray(pkg.manifest.parts) ? pkg.manifest.parts : []) {
        if (entry && typeof entry.path === 'string') previous.set(entry.path, entry);
    }
    const entry = (fields: OefPartEntry): OefPartEntry => {
        const merged: OefPartEntry = { ...(previous.get(fields.path) ?? {}), ...fields };
        if (fields.namespace === undefined) delete merged.namespace;
        return merged;
    };
    const parts: OefPartEntry[] = [
        entry({ path: METADATA_PATH, mediaType: JSON_MEDIA_TYPE, role: 'metadata' }),
        entry({ path: OEF_DOCUMENT_PATH[pkg.type], mediaType: JSON_MEDIA_TYPE, role: 'document' }),
    ];
    for (const part of pkg.parts) {
        const fields: OefPartEntry = { path: part.path, mediaType: part.mediaType, role: part.role };
        const ns = part.namespace ?? (part.role === 'extension' ? namespaceFromPath(part.path) : undefined);
        if (ns !== undefined) fields.namespace = ns;
        parts.push(entry(fields));
    }
    const used = collectExtensionsUsed(pkg);

    // Keep the existing member order; put new members where the spec lists them.
    const out: Record<string, unknown> = {};
    let wroteParts = false;
    let wroteUsed = false;
    for (const [key, value] of Object.entries(pkg.manifest)) {
        if (key === 'parts') {
            out.parts = parts;
            wroteParts = true;
            if (!wroteUsed && used.length > 0 && !('extensionsUsed' in pkg.manifest)) {
                out.extensionsUsed = used;
                wroteUsed = true;
            }
        } else if (key === 'extensionsUsed') {
            if (used.length > 0) out.extensionsUsed = used;
            wroteUsed = true;
        } else {
            // defineProperty: an unknown member named `__proto__` is kept as an own member.
            Object.defineProperty(out, key, { value, enumerable: true, writable: true, configurable: true });
        }
    }
    if (!wroteParts) out.parts = parts;
    if (!wroteUsed && used.length > 0) out.extensionsUsed = used;
    return out as unknown as OefManifest;
}

// ── Writing ──────────────────────────────────────────────────────────

export interface WriteOefOptions {
    /** Indent JSON parts by two spaces. Default false (compact). */
    pretty?: boolean;
    /**
     * Compression for each entry other than `mimetype` (always stored). The
     * default deflates JSON and other uncompressed data, and stores media
     * that is already compressed (PNG, JPEG, GIF, WebP, ZIP-based types).
     */
    compression?: ZipCompression | ((path: string, mediaType: string) => ZipCompression | undefined);
    /**
     * Pack stitch programs into a `stitches.bin` part (SPEC.md §5.5). Every
     * program that can be packed and has at least `packMinPoints` points is
     * packed; the rest stay inline. Default true. Reading expands them again,
     * so this only changes the bytes, not what `readOefPackage` returns.
     */
    packStitches?: boolean;
    /** Leave programs with fewer points than this inline. Default 16. */
    packMinPoints?: number;
    /** DEFLATE level for deflated entries, 1 (fastest) to 9 (smallest). Default 9. */
    deflateLevel?: number;
}

/** Media types stored rather than deflated by default: they are compressed already. */
export function isPrecompressedMediaType(mediaType: string): boolean {
    const t = mediaType.toLowerCase().split(';')[0]!.trim();
    return (
        t === 'image/png' || t === 'image/jpeg' || t === 'image/gif' || t === 'image/webp' || t === 'image/avif' ||
        t === 'application/zip' || t === 'application/gzip' || t.endsWith('+zip') ||
        t === 'font/woff' || t === 'font/woff2' || t.startsWith('video/') || t === 'audio/mpeg'
    );
}

/**
 * Serialise a package. Entries are written in the order `mimetype`,
 * `manifest.json`, `metadata.json`, the document, `stitches.bin` (when
 * programs are packed, see `WriteOefOptions.packStitches`), then
 * `pkg.parts`. ZIP timestamps come from `manifest.modified` (else 1980-01-01
 * 00:00), so the same package always gives the same bytes. `pkg` is not
 * changed.
 */
export function writeOefPackage(pkg: OefPackage, options: WriteOefOptions = {}): Uint8Array {
    // A native implementation does the work when a host installed one (backend.ts); the TypeScript below is its reference and fallback.
    const viaCore = coreWritePackage(pkg, options);
    if (viaCore) return viaCore;
    if (pkg.type !== 'design' && pkg.type !== 'font') {
        throw new OefError(`Package type must be "design" or "font", not ${JSON.stringify((pkg as { type?: unknown }).type)}`);
    }
    if (!isPlainObject(pkg.manifest)) throw new OefError('Package has no manifest object');
    if (pkg.manifest.type !== pkg.type) {
        throw new OefError(`manifest.type is ${JSON.stringify(pkg.manifest.type)} but the package is a ${pkg.type}`);
    }
    const documentPath = OEF_DOCUMENT_PATH[pkg.type];
    if (pkg.manifest.document !== documentPath) {
        throw new OefError(`manifest.document must be "${documentPath}" for a ${pkg.type} package, not ${JSON.stringify(pkg.manifest.document)}`);
    }
    // Only this package's own entries: a design may keep an unknown part named font.json, and vice versa.
    const reserved = new Set([MIMETYPE_PATH, MANIFEST_PATH, METADATA_PATH, documentPath]);
    for (const part of pkg.parts) {
        if (reserved.has(part.path)) throw new OefError(`Part path "${part.path}" is reserved for a package's own entries`);
        if (!(part.data instanceof Uint8Array)) throw new OefError(`Part "${part.path}" data is not a Uint8Array`);
    }

    // Packed stitch programs (SPEC.md §5.5) go in a part of their own, first after the document.
    let document: unknown = pkg.document;
    let parts = pkg.parts;
    if (options.packStitches ?? true) {
        const minPoints = options.packMinPoints ?? DEFAULT_PACK_MIN_POINTS;
        if (!(minPoints >= 0)) throw new OefError(`packMinPoints must be 0 or more, not ${minPoints}`);
        const path = freePartPath(pkg.parts, PACKED_STITCHES_PATH);
        const packed = packDocument(pkg.type, pkg.document, { part: path, minPoints });
        if (packed) {
            document = packed.document;
            parts = [{ path, mediaType: PACKED_STITCHES_MEDIA_TYPE, role: PACKED_STITCHES_ROLE, data: packed.data }, ...pkg.parts];
        }
    }
    const manifest = refreshManifest({ ...pkg, document, parts } as OefPackage);

    const indent = options.pretty ? 2 : undefined;
    const choose = (path: string, mediaType: string): ZipCompression => {
        const c = options.compression;
        const picked = typeof c === 'function' ? c(path, mediaType) : c;
        return picked ?? (isPrecompressedMediaType(mediaType) ? 'store' : 'deflate');
    };
    const json = (path: string, value: unknown): ZipWriteEntry => ({
        name: path,
        data: utf8Encode(stringifyJson(value, path, indent)),
        compression: choose(path, JSON_MEDIA_TYPE),
    });
    const entries: ZipWriteEntry[] = [
        { name: MIMETYPE_PATH, data: utf8Encode(OEF_MEDIA_TYPE[pkg.type]), compression: 'store' },
        json(MANIFEST_PATH, manifest),
        json(METADATA_PATH, pkg.metadata ?? {}),
        json(documentPath, document),
    ];
    for (const part of parts) entries.push({ name: part.path, data: part.data, compression: choose(part.path, part.mediaType) });

    return writeZip(entries, { modified: zipDate(manifest.modified), level: options.deflateLevel });
}

/** The classes of the errors a native implementation reports for a package (errors.ts). */
const PACKAGE_ERRORS = { ZipError: (message: string): Error => new ZipError(message) };

/**
 * `writeOefPackage` by the native implementation; `null` when the TypeScript
 * should run: there is none, or the package or the options are not what the
 * types say (the TypeScript says what is wrong with them), or `compression`
 * is a function, which only JavaScript can call.
 *
 * The manifest, the metadata and the document travel as JSON text, so they
 * must be exactly JSON (`isPlainJson`). The ZIP timestamp is decided here, by
 * this engine's `Date.parse`, as the TypeScript decides it.
 */
function coreWritePackage(pkg: OefPackage, options: WriteOefOptions): Uint8Array | null {
    if (!oefCoreWants('oef.writePackage')) return null;
    if (pkg === null || typeof pkg !== 'object' || options === null || typeof options !== 'object') return null;
    if ((pkg.type !== 'design' && pkg.type !== 'font') || !Array.isArray(pkg.parts)) return null;
    const { compression, packMinPoints, deflateLevel } = options as { compression?: unknown; packMinPoints?: unknown; deflateLevel?: unknown };
    if (typeof compression === 'function') return null;
    if (packMinPoints !== undefined && packMinPoints !== null && typeof packMinPoints !== 'number') return null;
    if (deflateLevel !== undefined && deflateLevel !== null && typeof deflateLevel !== 'number') return null;
    // Exactly JSON: a member set to `undefined` is not an absent one to the writer (it holds a place in
    // the manifest's member order, and names a namespace in an `extensions` object).
    const manifest: unknown = pkg.manifest;
    if (!isPlainJson(manifest, 0, true) || !(pkg.metadata === undefined || isPlainJson(pkg.metadata, 0, true)) || !isPlainJson(pkg.document, 0, true)) return null;

    const parts: { path: string; mediaType: string; role: string; namespace?: string }[] = [];
    const blobs: Uint8Array[] = [encodeText(JSON.stringify([manifest, pkg.metadata ?? null, pkg.document]))];
    for (const part of pkg.parts as unknown[]) {
        if (part === null || typeof part !== 'object') return null;
        const { path, mediaType, role, namespace, data } = part as Record<string, unknown>;
        if (typeof path !== 'string' || typeof mediaType !== 'string' || typeof role !== 'string' || !(data instanceof Uint8Array)) return null;
        if (!isWellFormed(path) || !isWellFormed(mediaType) || !isWellFormed(role)) return null;
        if (namespace !== undefined && namespace !== null && (typeof namespace !== 'string' || !isWellFormed(namespace))) return null;
        parts.push({ path, mediaType, role, namespace: namespace ?? undefined });
        blobs.push(data);
    }
    const modified = isPlainObject(manifest) && typeof manifest.modified === 'string' ? Date.parse(manifest.modified) : NaN;
    const viaCore = coreResult(
        'oef.writePackage',
        {
            type: pkg.type,
            parts,
            pretty: !!options.pretty,
            compression: compression === undefined || compression === null ? undefined : compression === 'deflate' ? 'deflate' : 'store',
            packStitches: !!(options.packStitches ?? true),
            packMinPoints: typeof packMinPoints === 'number' ? coreNumber(packMinPoints) : undefined,
            deflateLevel: typeof deflateLevel === 'number' ? coreNumber(deflateLevel) : undefined,
            zipModified: Number.isFinite(modified) ? modified : null,
        },
        blobs,
        PACKAGE_ERRORS,
    );
    return viaCore ? viaCore.blobs[0]! : null;
}

/** `preferred`, or `stem-2.ext`, `stem-3.ext`, … when a part already has that path. */
function freePartPath(parts: readonly OefBinaryPart[], preferred: string): string {
    const taken = new Set(parts.map((p) => p.path));
    if (!taken.has(preferred)) return preferred;
    const dot = preferred.lastIndexOf('.');
    const [stem, ext] = dot > 0 ? [preferred.slice(0, dot), preferred.slice(dot)] : [preferred, ''];
    for (let i = 2; ; i++) {
        const candidate = `${stem}-${i}${ext}`;
        if (!taken.has(candidate)) return candidate;
    }
}

function zipDate(modified: unknown): Date | undefined {
    if (typeof modified !== 'string') return undefined;
    const ms = Date.parse(modified);
    return Number.isFinite(ms) ? new Date(ms) : undefined;
}

/** `JSON.stringify`, refusing values that JSON cannot carry faithfully (non-finite numbers, binary data). */
function stringifyJson(value: unknown, part: string, indent: number | undefined): string {
    assertJsonSafe(value, part);
    return JSON.stringify(value, null, indent);
}

function assertJsonSafe(root: unknown, part: string): void {
    const stack: [unknown, string][] = [[root, '']];
    while (stack.length > 0) {
        const [value, path] = stack.pop()!;
        if (typeof value === 'number') {
            if (!Number.isFinite(value)) throw new OefError(`${part}${path || '/'}: ${value} is not a finite number; JSON parts must hold finite numbers`);
        } else if (typeof value === 'bigint') {
            throw new OefError(`${part}${path || '/'}: a BigInt cannot be written as JSON`);
        } else if (Array.isArray(value)) {
            for (let i = 0; i < value.length; i++) {
                const item: unknown = value[i];
                if (typeof item === 'number') {
                    if (!Number.isFinite(item)) throw new OefError(`${part}${path}/${i}: ${item} is not a finite number; JSON parts must hold finite numbers`);
                } else if (item !== null && typeof item === 'object') {
                    stack.push([item, `${path}/${i}`]);
                }
            }
        } else if (value !== null && typeof value === 'object') {
            if (ArrayBuffer.isView(value)) throw new OefError(`${part}${path || '/'}: binary data cannot be written as JSON; put it in a part`);
            if (typeof (value as { toJSON?: unknown }).toJSON === 'function') continue;
            for (const [key, member] of Object.entries(value as Record<string, unknown>)) {
                if (member !== null && (typeof member === 'object' || typeof member === 'number' || typeof member === 'bigint')) {
                    stack.push([member, `${path}/${key.replace(/~/g, '~0').replace(/\//g, '~1')}`]);
                }
            }
        }
    }
}

// ── Reading ──────────────────────────────────────────────────────────

export interface ReadOefOptions extends ZipReadOptions {
    /**
     * Read a 0.x package with a newer minor version than 0.1, with a warning.
     * Default false: 0.x minors may break compatibility (SPEC.md §2.5).
     */
    allowNewerMinor?: boolean;
    /**
     * Refuse packages that break the container rules a reader can still work
     * around: `mimetype` not first, compressed or with an extra field;
     * `manifest.document` naming the wrong part; no `metadata.json`.
     * Default true. When false these are reported through `onWarning`.
     */
    strict?: boolean;
    /** Run `validatePackage` and throw `OefValidationError` when it finds errors. Default false. */
    validate?: boolean;
    /** Deepest JSON nesting accepted in a JSON part. Default 256. */
    maxJsonDepth?: number;
    /** Receives non-fatal problems (newer minor version, unlisted parts, …). */
    onWarning?: (message: string) => void;
}

/**
 * The package type from the first bytes of a file (SPEC.md §2.2, §13):
 * `PK\x03\x04`, a stored entry named `mimetype` at offset 30, and its media
 * type at offset 38. `null` when the bytes are not an OEF package.
 */
export function sniffOefType(bytes: Uint8Array): OefPackageType | null {
    if (bytes.length < 38 + OEF_MEDIA_TYPE.font.length) return null;
    if (bytes[0] !== 0x50 || bytes[1] !== 0x4b || bytes[2] !== 0x03 || bytes[3] !== 0x04) return null;
    const u16 = (o: number): number => bytes[o]! | (bytes[o + 1]! << 8);
    const u32 = (o: number): number => (u16(o) | (u16(o + 2) << 16)) >>> 0;
    if (u16(8) !== 0 || u16(26) !== 8 || u16(28) !== 0) return null;
    if (asciiAt(bytes, 30, 8) !== MIMETYPE_PATH) return null;
    const size = u32(18);
    const hasDescriptor = (u16(6) & 0x0008) !== 0;
    for (const type of ['design', 'font'] as const) {
        const media = OEF_MEDIA_TYPE[type];
        if (bytes.length < 38 + media.length) continue;
        if (asciiAt(bytes, 38, media.length) !== media) continue;
        if (size === media.length || (hasDescriptor && size === 0)) return type;
    }
    return null;
}

function asciiAt(bytes: Uint8Array, offset: number, length: number): string {
    let s = '';
    for (let i = 0; i < length; i++) s += String.fromCharCode(bytes[offset + i]!);
    return s;
}

/** Parse an OEF version string, `"<major>.<minor>"`. */
export function parseOefVersion(version: unknown): { major: number; minor: number } | null {
    if (typeof version !== 'string') return null;
    const m = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/.exec(version);
    return m ? { major: Number(m[1]), minor: Number(m[2]) } : null;
}

/**
 * Read a design or font package. See `ReadOefOptions`. Packed stitch programs
 * (SPEC.md §5.5) are expanded, so every program in the returned document has
 * `ops`; the `stitches` parts they were read from are left out of `parts` and
 * of the returned `manifest.parts`.
 */
export function readOefPackage(bytes: Uint8Array, options: ReadOefOptions = {}): OefPackage {
    // A native implementation does the work when a host installed one (backend.ts); the TypeScript below is its reference and fallback.
    const viaCore = coreReadPackage(bytes, options);
    if (viaCore) return viaCore;
    const strict = options.strict ?? true;
    const warn = options.onWarning ?? (() => undefined);
    const maxDepth = options.maxJsonDepth ?? 256;
    const lenient = (message: string): void => {
        if (strict) throw new OefError(message);
        warn(message);
    };

    const zip = new ZipReader(bytes, options);

    // mimetype (SPEC.md §2.2)
    const mimeEntry = zip.get(MIMETYPE_PATH);
    if (!mimeEntry) throw new OefError('Not an OEF package: there is no "mimetype" entry');
    const mediaType = asciiOrNull(zip.read(mimeEntry));
    const type = (Object.keys(OEF_MEDIA_TYPE) as OefPackageType[]).find((t) => OEF_MEDIA_TYPE[t] === mediaType);
    if (!type) throw new OefError(`Not an OEF package: unknown media type ${JSON.stringify(mediaType)} in "mimetype"`);
    const first = zip.entries.reduce((a, b) => (b.localHeaderOffset < a.localHeaderOffset ? b : a));
    if (first !== mimeEntry || mimeEntry.localHeaderOffset !== 0) lenient('"mimetype" must be the first entry in the archive');
    if (mimeEntry.method !== 0) lenient('"mimetype" must be stored, not compressed');
    if (mimeEntry.localExtraLength !== 0) lenient('"mimetype" must not have an extra field');

    // manifest.json (SPEC.md §2.4, §2.5)
    if (!zip.has(MANIFEST_PATH)) throw new OefError('Package has no manifest.json');
    const manifest = parseJsonPart(zip.read(MANIFEST_PATH), MANIFEST_PATH, maxDepth);
    if (!isPlainObject(manifest)) throw new OefError('manifest.json must hold a JSON object');
    checkVersion(manifest.oef, options.allowNewerMinor ?? false, warn);
    if (manifest.type !== type) {
        throw new OefError(`manifest.json says type ${JSON.stringify(manifest.type)} but "mimetype" says ${type}`);
    }
    const documentPath = OEF_DOCUMENT_PATH[type];
    if (manifest.document !== documentPath) {
        lenient(`manifest.document must be "${documentPath}" for a ${type} package, not ${JSON.stringify(manifest.document)}`);
    }
    // §2.4: a reader must know what the package requires, so a malformed list is not skipped over.
    const required = manifest.extensionsRequired;
    if (required !== undefined && required !== null && (!Array.isArray(required) || required.some((ns) => typeof ns !== 'string'))) {
        throw new OefError(`manifest.extensionsRequired must be an array of namespaces, not ${JSON.stringify(required)}`);
    }

    // metadata.json (SPEC.md §3)
    let metadata: OefMetadata = {};
    if (zip.has(METADATA_PATH)) {
        const parsed = parseJsonPart(zip.read(METADATA_PATH), METADATA_PATH, maxDepth);
        if (!isPlainObject(parsed)) throw new OefError('metadata.json must hold a JSON object');
        metadata = parsed as OefMetadata;
    } else {
        lenient('Package has no metadata.json');
    }

    // The document (SPEC.md §8, §9)
    if (!zip.has(documentPath)) throw new OefError(`${type === 'design' ? 'Design' : 'Font'} package has no ${documentPath}`);
    const document = parseJsonPart(zip.read(documentPath), documentPath, maxDepth);
    if (!isPlainObject(document)) throw new OefError(`${documentPath} must hold a JSON object`);
    checkRequiredMembers(type, document, documentPath);

    const listed = new Map<string, OefPartEntry>();
    if (Array.isArray(manifest.parts)) {
        for (const p of manifest.parts as unknown[]) {
            if (isPlainObject(p) && typeof p.path === 'string') listed.set(p.path, p as unknown as OefPartEntry);
        }
    }
    const own = new Set([MIMETYPE_PATH, MANIFEST_PATH, METADATA_PATH, documentPath]);

    // Packed stitch programs (SPEC.md §5.5) are expanded; the parts they came from are not kept.
    const consumed = new Set<string>();
    const expanded = expandPackedPrograms(type, document, documentPath, {
        part(path: string, where: string): Uint8Array {
            const entry = own.has(path) ? undefined : zip.get(path);
            if (!entry || entry.isDirectory) throw new OefError(`${where}: packed.part "${path}" is not a part of this package`);
            const listing = listed.get(path);
            const role = typeof listing?.role === 'string' ? listing.role : inferPart(path).role;
            if (role === PACKED_STITCHES_ROLE) {
                consumed.add(path);
            } else {
                // Lenient: expand from it, but keep the part, which may hold something else too.
                lenient(`${where}: packed.part "${path}" has role ${JSON.stringify(role)}; packed programs must be in a part with role "${PACKED_STITCHES_ROLE}"`);
            }
            return zip.read(entry);
        },
    });
    // What every reader computes with has the type the spec gives it (shape.ts): no null glyph,
    // no program without ops, no unitsPerMm of 0. Checked on the expanded programs.
    assertDocumentShape(type, expanded, documentPath);

    // Every other entry is a part, kept as bytes.
    const parts: OefBinaryPart[] = [];
    const byOffset = [...zip.entries].sort((a, b) => a.localHeaderOffset - b.localHeaderOffset);
    for (const entry of byOffset) {
        if (entry.isDirectory || own.has(entry.name)) continue;
        const listing = listed.get(entry.name);
        if (!listing) warn(`"${entry.name}" is not listed in manifest.parts`);
        if (consumed.has(entry.name)) continue;
        const data = zip.read(entry);
        const inferred = inferPart(entry.name);
        const part: OefBinaryPart = {
            path: entry.name,
            mediaType: typeof listing?.mediaType === 'string' ? listing.mediaType : inferred.mediaType,
            role: (typeof listing?.role === 'string' ? listing.role : inferred.role) as OefBinaryPart['role'],
            data,
        };
        const ns = typeof listing?.namespace === 'string' ? listing.namespace : listing ? undefined : inferred.namespace;
        if (ns !== undefined) part.namespace = ns;
        if (part.role === PACKED_STITCHES_ROLE) warn(`"${entry.name}" has role "${PACKED_STITCHES_ROLE}" but no program is packed in it; it is kept as it is`);
        parts.push(part);
    }
    for (const path of listed.keys()) {
        if (path !== METADATA_PATH && path !== documentPath && !zip.has(path)) warn(`manifest.parts lists "${path}", which is not in the archive`);
    }
    // The in-memory manifest describes the in-memory package, which has no packed parts.
    if (consumed.size > 0 && Array.isArray(manifest.parts)) {
        manifest.parts = (manifest.parts as unknown[]).filter((p) => !(isPlainObject(p) && typeof p.path === 'string' && consumed.has(p.path)));
    }

    const pkg = { type, manifest, metadata, document: expanded, parts } as unknown as OefPackage;
    if (options.validate) {
        const issues = validatePackage(pkg);
        if (issues.some((i) => i.severity === 'error')) throw new OefValidationError(issues);
    }
    return pkg;
}

/**
 * `readOefPackage` by the native implementation; `null` when the TypeScript
 * should run: there is none, the options are not what the types say, or the
 * answer is one only JavaScript can give (the wording of a `JSON.parse`
 * error, a string with an unpaired surrogate).
 *
 * The warnings it raised are given to `onWarning` in order, then its error is
 * thrown, as the class the TypeScript throws.
 */
function coreReadPackage(bytes: Uint8Array, options: ReadOefOptions): OefPackage | null {
    if (!oefCoreWants('oef.readPackage')) return null;
    if (!(bytes instanceof Uint8Array) || !coreTakes([bytes]) || options === null || typeof options !== 'object') return null;
    const { onWarning } = options;
    if (onWarning !== undefined && onWarning !== null && typeof onWarning !== 'function') return null;
    const limits = zipLimitArguments(options);
    const maxJsonDepth: unknown = options.maxJsonDepth ?? 256;
    if (!limits || typeof maxJsonDepth !== 'number' || Number.isNaN(maxJsonDepth)) return null;
    const result = oefCore(
        'oef.readPackage',
        {
            ...limits,
            allowNewerMinor: !!(options.allowNewerMinor ?? false),
            strict: !!(options.strict ?? true),
            validate: !!options.validate,
            maxJsonDepth: coreNumber(maxJsonDepth),
        },
        [bytes],
    );
    if (!result) return null;
    const json = result.json as {
        declined?: unknown;
        error?: { name?: unknown; message?: unknown };
        issues?: OefIssue[];
        warnings?: string[];
        type: OefPackageType;
        parts: { path: string; mediaType: string; role: string; namespace?: string; stored?: [number, number] }[];
    } | null;
    if (json === null || typeof json !== 'object' || json.declined !== undefined) return null;
    if (onWarning) for (const message of json.warnings ?? []) onWarning(message);
    if (json.error) {
        throw coreError(json.error, { ...PACKAGE_ERRORS, OefValidationError: () => new OefValidationError(json.issues ?? []) });
    }
    const [manifest, metadata, document] = JSON.parse(decodeText(result.blobs[0]!)) as [unknown, unknown, unknown];
    // A stored part is taken from `bytes` here, as `ZipReader.read` takes it; an inflated one is a blob.
    let inflated = 1;
    const parts = json.parts.map((listed) => {
        const data = listed.stored ? bytes.subarray(listed.stored[0], listed.stored[0] + listed.stored[1]).slice() : result.blobs[inflated++]!;
        const part = { path: listed.path, mediaType: listed.mediaType, role: listed.role, data } as OefBinaryPart;
        if (listed.namespace !== undefined) part.namespace = listed.namespace;
        return part;
    });
    return { type: json.type, manifest, metadata, document, parts } as unknown as OefPackage;
}

/** Read a design package (`.oed`); throws if the bytes hold a font. */
export function readOefDesign(bytes: Uint8Array, options?: ReadOefOptions): OefDesignPackage {
    const pkg = readOefPackage(bytes, options);
    if (pkg.type !== 'design') throw new OefError('Expected a design package (.oed), but this is a font package (.oef)');
    return pkg;
}

/** Read a font package (`.oef`); throws if the bytes hold a design. */
export function readOefFont(bytes: Uint8Array, options?: ReadOefOptions): OefFontPackage {
    const pkg = readOefPackage(bytes, options);
    if (pkg.type !== 'font') throw new OefError('Expected a font package (.oef), but this is a design package (.oed)');
    return pkg;
}

function checkVersion(version: unknown, allowNewerMinor: boolean, warn: (m: string) => void): void {
    const v = parseOefVersion(version);
    if (!v) throw new OefError(`manifest.oef must be a version "<major>.<minor>", not ${JSON.stringify(version)}`);
    const supported = parseOefVersion(OEF_VERSION)!;
    if (v.major !== supported.major) {
        throw new OefError(`OEF ${version as string} is not supported: this reader implements major version ${supported.major} (OEF ${OEF_VERSION})`);
    }
    if (v.minor === supported.minor) return;
    if (v.minor > supported.minor && allowNewerMinor) {
        warn(`This package is OEF ${version as string}, newer than ${OEF_VERSION}; members and object types this reader does not know are kept but ignored`);
        return;
    }
    throw new OefError(
        `OEF ${version as string} is not supported: this reader implements OEF ${OEF_VERSION}, and 0.x minor versions may break compatibility` +
            (v.minor > supported.minor ? ' (pass allowNewerMinor to try anyway)' : ''),
    );
}

const REQUIRED_MEMBERS: Record<OefPackageType, [string, 'number' | 'string' | 'array' | 'object'][]> = {
    design: [['unitsPerMm', 'number'], ['threads', 'array'], ['objects', 'array']],
    font: [['unitsPerMm', 'number'], ['family', 'string'], ['kind', 'string'], ['metrics', 'object'], ['threads', 'array'], ['glyphs', 'array']],
};

function checkRequiredMembers(type: OefPackageType, document: Record<string, unknown>, path: string): void {
    const problems: string[] = [];
    for (const [member, kind] of REQUIRED_MEMBERS[type]) {
        const value = document[member];
        const ok =
            kind === 'array' ? Array.isArray(value) : kind === 'object' ? isPlainObject(value) : typeof value === kind;
        if (!ok) problems.push(value === undefined ? `"${member}" is missing` : `"${member}" must be ${kind === 'array' || kind === 'object' ? `an ${kind}` : `a ${kind}`}`);
    }
    if (problems.length > 0) throw new OefError(`${path} is missing required members: ${problems.join(', ')}`);
}

/**
 * The document with every packed program (SPEC.md §5.5) replaced by its
 * inline form, `ops` taking the place of `packed`. `source.part` returns a
 * part's bytes (and checks its role). Throws `OefError`, naming the
 * program's JSON Pointer, on a malformed reference or record stream.
 */
function expandPackedPrograms(
    type: OefPackageType,
    document: Record<string, unknown>,
    documentPath: string,
    source: { part(path: string, where: string): Uint8Array },
): Record<string, unknown> {
    const threads = threadIds(document);
    const cache = new Map<string, Uint8Array>();
    return mapStitchPrograms(type, document, (program, pointer) => {
        const ref = program.packed;
        if (ref === undefined || ref === null) return undefined;
        const where = `${documentPath}#${pointer}`;
        if (program.ops !== undefined && program.ops !== null) throw new OefError(`${where}: a program has "ops" or "packed", not both`);
        if (!isPlainObject(ref)) throw new OefError(`${where}/packed must be an object with part, offset and length`);
        const { part, offset, length } = ref;
        if (typeof part !== 'string' || part === '') throw new OefError(`${where}/packed/part must be the path of a part`);
        for (const [name, value] of [['offset', offset], ['length', length]] as const) {
            if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 0xffffffff) {
                throw new OefError(`${where}/packed/${name} must be an integer from 0 to 4294967295, not ${JSON.stringify(value)}`);
            }
        }
        let data = cache.get(part);
        if (!data) {
            data = source.part(part, where);
            cache.set(part, data);
        }
        const start = offset as number;
        const end = start + (length as number);
        if (end > data.length) throw new OefError(`${where}: packed bytes ${start} to ${end} are outside "${part}", which has ${data.length} bytes`);
        let ops: unknown[];
        try {
            ops = decodePackedOps(data, threads, start, end);
        } catch (e) {
            throw new OefError(`${where}: the packed program in "${part}" is malformed: ${(e as Error).message}`);
        }
        return replaceProgramMember(program, 'packed', 'ops', ops);
    });
}

function parseJsonPart(bytes: Uint8Array, path: string, maxDepth: number): unknown {
    if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
        throw new OefError(`${path} starts with a byte order mark; JSON parts must be UTF-8 without one`);
    }
    let text: string;
    try {
        text = utf8Decode(bytes);
    } catch (e) {
        throw new OefError(`${path} is not valid UTF-8: ${(e as Error).message}`);
    }
    const depth = jsonDepth(text);
    if (depth > maxDepth) throw new OefError(`${path} nests ${depth} levels deep, more than the limit of ${maxDepth}`);
    try {
        return JSON.parse(text);
    } catch (e) {
        throw new OefError(`${path} is not valid JSON: ${(e as Error).message}`);
    }
}

/** Maximum bracket nesting in JSON text, ignoring brackets inside strings. */
function jsonDepth(text: string): number {
    let depth = 0;
    let max = 0;
    let inString = false;
    for (let i = 0; i < text.length; i++) {
        const c = text.charCodeAt(i);
        if (inString) {
            if (c === 0x5c) i++;
            else if (c === 0x22) inString = false;
        } else if (c === 0x22) {
            inString = true;
        } else if (c === 0x7b || c === 0x5b) {
            if (++depth > max) max = depth;
        } else if (c === 0x7d || c === 0x5d) {
            depth--;
        }
    }
    return max;
}

function asciiOrNull(bytes: Uint8Array): string | null {
    if (bytes.length > 128) return null;
    let s = '';
    for (const b of bytes) {
        if (b > 0x7e || b < 0x20) return null;
        s += String.fromCharCode(b);
    }
    return s;
}

const EXTENSION_MEDIA_TYPES: Record<string, string> = {
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    gif: 'image/gif',
    webp: 'image/webp',
    svg: 'image/svg+xml',
    json: 'application/json',
    txt: 'text/plain',
    md: 'text/markdown',
    xml: 'application/xml',
    pdf: 'application/pdf',
    oed: OEF_MEDIA_TYPE.design,
    oef: OEF_MEDIA_TYPE.font,
};

/** Best guess at an unlisted entry's role and media type, from its path. */
function inferPart(path: string): { role: OefBinaryPart['role']; mediaType: string; namespace?: string } {
    const ext = /\.([A-Za-z0-9]+)$/.exec(path)?.[1]?.toLowerCase() ?? '';
    const mediaType = EXTENSION_MEDIA_TYPES[ext] ?? 'application/octet-stream';
    if (path === 'thumbnail.png') return { role: 'thumbnail', mediaType: 'image/png' };
    if (path === PACKED_STITCHES_PATH) return { role: PACKED_STITCHES_ROLE, mediaType: PACKED_STITCHES_MEDIA_TYPE };
    if (path.startsWith('previews/')) return { role: 'preview', mediaType };
    const ns = namespaceFromPath(path);
    if (ns) return { role: 'extension', mediaType, namespace: ns };
    return { role: 'asset', mediaType };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value) && !ArrayBuffer.isView(value);
}
