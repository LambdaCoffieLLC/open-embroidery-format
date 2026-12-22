/**
 * Digests (SPEC.md §4.8): how caches and bound extension data are checked
 * against the content they were generated from.
 */

import { coreResult } from './errors.js';
import { canonicalJson, isPlainJson } from './jcs.js';
import { sha256Hex } from './sha256.js';
import { encodeText, utf8Encode } from './utf8.js';
import type {
    Digest,
    OefDesignDocument,
    OefGlyph,
    OefObject,
    OefStitchProgram,
} from './types.js';

/** Members removed from an object to get its digest form. */
export const DIGEST_EXCLUDED_MEMBERS = ['stitches', 'extensions', 'name', 'locked'] as const;

/**
 * A copy of a JSON value without object members whose value is `null`, at
 * every depth (SPEC.md §4.8: absent and `null` mean the same, §1.3). Array
 * elements are kept.
 */
export function stripNullMembers(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(stripNullMembers);
    if (value !== null && typeof value === 'object' && !ArrayBuffer.isView(value)) {
        const out: Record<string, unknown> = {};
        for (const [key, member] of Object.entries(value as Record<string, unknown>)) {
            if (member === null || member === undefined) continue;
            Object.defineProperty(out, key, { value: stripNullMembers(member), enumerable: true, writable: true, configurable: true });
        }
        return out;
    }
    return value;
}

/** `sha256:<hex>` of raw bytes (used for font file digests, SPEC.md §6.7). */
export function digestBytes(bytes: Uint8Array): Digest {
    // A native implementation does the work when a host installed one (backend.ts); the TypeScript below is its reference and fallback.
    const viaCore = bytes instanceof Uint8Array ? coreResult('oef.digestBytes', undefined, [bytes]) : null;
    if (viaCore) return viaCore.json.value as Digest;
    return `sha256:${sha256Hex(bytes)}`;
}

/** `sha256:<hex>` of the JCS form of a JSON value. */
export function digestJson(value: unknown): Digest {
    const viaCore = coreDigest('oef.digestJson', value);
    if (viaCore) return viaCore;
    return digestBytes(utf8Encode(canonicalJson(value)));
}

/**
 * A digest by the native implementation, for a value that is plain JSON
 * (`isPlainJson`); `null` when the TypeScript should run. The value travels
 * as its `JSON.stringify` text.
 */
function coreDigest(op: string, value: unknown): Digest | null {
    if (!isPlainJson(value)) return null;
    const viaCore = coreResult(op, undefined, [encodeText(JSON.stringify(value))]);
    return viaCore ? (viaCore.json.value as Digest) : null;
}

/** `digestJson` after removing `null` members (the digests of SPEC.md §4.8). */
function digestContent(value: unknown): Digest {
    return digestJson(stripNullMembers(value));
}

/**
 * The digest form of an object: without the members that do not change how
 * it sews, recursively through `children`. A `stitches` object keeps its
 * `stitches`, which are its content rather than a cache (SPEC.md §4.8, §6.8).
 * `hidden` is kept: hiding an object changes what its group or design sews.
 */
export function objectDigestForm(object: OefObject | Record<string, unknown>): Record<string, unknown> {
    const keepStitches = (object as { type?: unknown }).type === 'stitches';
    const form: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(object)) {
        if (key === 'stitches' ? !keepStitches : (DIGEST_EXCLUDED_MEMBERS as readonly string[]).includes(key)) {
            continue;
        }
        const member =
            key === 'children' && Array.isArray(value)
                ? value.map((child) =>
                      child !== null && typeof child === 'object' ? objectDigestForm(child as Record<string, unknown>) : child,
                  )
                : value;
        // defineProperty: a member named `__proto__` stays an own member.
        Object.defineProperty(form, key, { value: member, enumerable: true, writable: true, configurable: true });
    }
    return form;
}

export function objectDigest(object: OefObject | Record<string, unknown>): Digest {
    const viaCore = coreDigest('oef.objectDigest', object);
    if (viaCore) return viaCore;
    return digestContent(objectDigestForm(object));
}

/**
 * The glyph digest (SPEC.md §4.8): its objects' digest forms, its advance and
 * its stitch sets (without their `extensions`). Bound extension data on a
 * glyph is checked against it.
 */
export function glyphDigest(glyph: Pick<OefGlyph, 'objects' | 'advance' | 'stitches'>): Digest {
    // Only the members the digest reads cross to the native implementation.
    const viaCore =
        glyph !== null && typeof glyph === 'object'
            ? coreDigest('oef.glyphDigest', { objects: glyph.objects, advance: glyph.advance, stitches: glyph.stitches })
            : null;
    if (viaCore) return viaCore;
    return digestContent({
        objects: (glyph.objects ?? []).map((o) => objectDigestForm(o)),
        advance: glyph.advance,
        stitches: (glyph.stitches ?? []).map((set) => {
            const { extensions: _extensions, ...rest } = set;
            return rest;
        }),
    });
}

/**
 * The design digest: the objects' digest forms and the document members
 * every object's stitches depend on (SPEC.md §4.8).
 */
export function designDigest(
    design: Pick<OefDesignDocument, 'objects' | 'machine'> & Partial<Pick<OefDesignDocument, 'unitsPerMm' | 'defaults'>>,
): Digest {
    const viaCore =
        design !== null && typeof design === 'object'
            ? coreDigest('oef.designDigest', { objects: design.objects, machine: design.machine, unitsPerMm: design.unitsPerMm, defaults: design.defaults })
            : null;
    if (viaCore) return viaCore;
    return digestContent({
        objects: design.objects.map((o) => objectDigestForm(o)),
        machine: design.machine,
        unitsPerMm: design.unitsPerMm,
        defaults: design.defaults,
    });
}

/**
 * Whether a cache is current for an owner whose digest is `ownerDigest`.
 * A cache with no `sourceDigest` is treated as current only when
 * `trustUndigested` (SPEC.md §5.4: it MAY be used).
 */
export function isCacheCurrent(
    program: Pick<OefStitchProgram, 'sourceDigest'> | undefined,
    ownerDigest: Digest,
    trustUndigested = true,
): boolean {
    if (!program) return false;
    if (program.sourceDigest === undefined) return trustUndigested;
    return program.sourceDigest === ownerDigest;
}
