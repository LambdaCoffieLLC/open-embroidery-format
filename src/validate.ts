/**
 * Validation of OEF documents and packages.
 *
 * Errors are breaches of what SPEC.md states as a MUST (or as the type of a
 * member); warnings are cheap SHOULD checks and things a reader skips
 * (unknown object types, ops and enum values). This is not a JSON Schema
 * engine: the schemas in `schemas/` check structure, this checks meaning
 * (references, uniqueness, path syntax, ranges).
 *
 * Paths are JSON Pointers (RFC 6901) into the part named by `part`.
 */

import { designDigest, objectDigest } from './digest.js';
import { coreResult } from './errors.js';
import { collectExtensionsUsed, isValidNamespace, namespaceFromPath } from './extensions.js';
import { isWellFormed } from './jcs.js';
import { decodePackedOps, forEachStitchProgram, jsonBlob, modelCore, PACKED_STITCHES_MEDIA_TYPE, PACKED_STITCHES_ROLE, threadIds } from './packed.js';
import { OefPathError, parsePathData, type OefPathCommand } from './path-data.js';
import { OEF_DOCUMENT_PATH, OEF_VERSION, type OefPackage } from './types.js';
import { zipNameProblem } from './zip.js';

export type OefIssueSeverity = 'error' | 'warning';

export interface OefIssue {
    severity: OefIssueSeverity;
    /** JSON Pointer to the member, `""` for the whole part. */
    path: string;
    message: string;
    /** The package part the path points into, or `"parts"` for `pkg.parts` itself (set by `validatePackage`). */
    part?: string;
}

/** Whether the issues include at least one error. */
export function hasErrors(issues: readonly OefIssue[]): boolean {
    return issues.some((i) => i.severity === 'error');
}

// ── A native implementation (backend.ts) ─────────────────────────────

/** Deepest nesting `isExactJson` accepts: within what a native implementation reads. */
const MAX_EXACT_DEPTH = 400;

/**
 * @internal Whether `value` is exactly what its `JSON.stringify` text says:
 * `null`, booleans, finite numbers, strings without unpaired surrogates,
 * arrays of these (no holes, no `undefined`) and plain objects of these. A
 * member set to `undefined` is not: this module reads it as absent in most
 * places, but lists it among an object's keys (the namespaces of
 * `extensions`, the layers of `layerThreads`), and the text leaves it out.
 * Anything else (a `NaN`, which the validator reports; a typed array, a class
 * instance) is for the TypeScript.
 */
export function isExactJson(value: unknown, depth = 0): boolean {
    if (value === null) return true;
    switch (typeof value) {
        case 'boolean':
            return true;
        case 'number':
            return Number.isFinite(value);
        case 'string':
            return isWellFormed(value);
        case 'object':
            break;
        default:
            return false;
    }
    if (depth > MAX_EXACT_DEPTH) return false;
    if (Array.isArray(value)) {
        for (let i = 0; i < value.length; i++) {
            const item: unknown = value[i];
            if (typeof item === 'number') {
                if (!Number.isFinite(item)) return false;
            } else if (!isExactJson(item, depth + 1)) {
                return false;
            }
        }
        return true;
    }
    const proto: unknown = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) return false;
    const record = value as Record<string, unknown>;
    for (const key of Object.keys(record)) {
        if (!isWellFormed(key) || !isExactJson(record[key], depth + 1)) return false;
    }
    return true;
}

/**
 * The issues of one document by the native implementation; `null` when the
 * TypeScript should run: there is none, the value is not exact JSON, or the
 * answer depends on the JavaScript engine (what `Date.parse` makes of a
 * `created` or `modified` that is not a date).
 */
function coreValidate(op: string, value: unknown): OefIssue[] | null {
    if (!modelCore(op)) return null;
    if (value !== undefined && !isExactJson(value)) return null;
    const viaCore = coreResult(op, undefined, value === undefined ? [] : [jsonBlob(value)]);
    return viaCore ? (viaCore.json.value as OefIssue[]) : null;
}

const NO_BYTES = new Uint8Array(0);

/** Whether a member a part is compared by is a value, not an object (two objects are the same only when they are one). */
function isScalar(value: unknown): boolean {
    return value === null || typeof value !== 'object';
}

/**
 * @internal A package as the native implementation's `validatePackage` takes
 * it, or `null` when it is not one it can be given whole. The JSON is the
 * package without its parts' data; the blobs after it are the bytes the
 * validator reads: all of a part a packed program names, the first eight of
 * `thumbnail.png` (a PNG signature), and none of any other part.
 */
export function packageForCore(pkg: unknown): { data: (number | null)[]; blobs: Uint8Array[] } | null {
    if (!isObj(pkg) || !isPlain(pkg)) return null;
    const { type, manifest, metadata, document } = pkg;
    for (const value of [type, manifest, metadata, document]) {
        if (value !== undefined && !isExactJson(value)) return null;
    }
    const named = new Set<string>();
    if (type === 'design' || type === 'font') {
        forEachStitchProgram(type, document, (program) => {
            const ref = program.packed;
            if (isObj(ref) && typeof ref.part === 'string') named.add(ref.part);
        });
    }
    const data: (number | null)[] = [];
    const blobs: Uint8Array[] = [NO_BYTES];
    let parts: unknown[] | undefined;
    if (Array.isArray(pkg.parts)) {
        parts = [];
        for (let i = 0; i < pkg.parts.length; i++) {
            const part: unknown = pkg.parts[i];
            if (!isObj(part)) {
                if (!isExactJson(part)) return null;
                parts.push(part);
                data.push(null);
                continue;
            }
            if (!isPlain(part)) return null;
            const { data: bytes, ...members } = part;
            const { path, mediaType, role, namespace } = members;
            if (!isScalar(path) || !isScalar(mediaType) || !isScalar(role)) return null;
            if (namespace !== undefined && namespace !== null && typeof namespace !== 'string') return null;
            if (!isExactJson(members)) return null;
            parts.push(members);
            if (bytes instanceof Uint8Array) {
                data.push(blobs.length);
                blobs.push(typeof path !== 'string' ? NO_BYTES : named.has(path) ? bytes : path === 'thumbnail.png' ? bytes.subarray(0, 8) : NO_BYTES);
            } else {
                data.push(null);
            }
        }
    }
    blobs[0] = jsonBlob({ type, manifest, metadata, document, parts });
    return { data, blobs };
}

function isPlain(value: object): boolean {
    const proto: unknown = Object.getPrototypeOf(value);
    return proto === Object.prototype || proto === null;
}

// ── Plumbing ─────────────────────────────────────────────────────────

type Json = Record<string, unknown>;

class Checker {
    readonly issues: OefIssue[] = [];
    error(path: string, message: string): void {
        this.issues.push({ severity: 'error', path, message });
    }
    warn(path: string, message: string): void {
        this.issues.push({ severity: 'warning', path, message });
    }
}

function ptr(base: string, key: string | number): string {
    return `${base}/${typeof key === 'number' ? key : key.replace(/~/g, '~0').replace(/\//g, '~1')}`;
}

function isObj(v: unknown): v is Json {
    return v !== null && typeof v === 'object' && !Array.isArray(v) && !ArrayBuffer.isView(v);
}

function kindOf(v: unknown): string {
    if (v === null) return 'null';
    if (Array.isArray(v)) return 'an array';
    if (typeof v === 'object') return 'an object';
    return `a ${typeof v}`;
}

/** The member, with `null` read as absent (SPEC.md §1.3). */
function get(o: Json, key: string): unknown {
    const v = o[key];
    return v === null ? undefined : v;
}

function required(c: Checker, o: Json, key: string, path: string, what = key): unknown {
    const v = get(o, key);
    if (v === undefined) c.error(ptr(path, key), `${what} is required`);
    return v;
}

function str(c: Checker, o: Json, key: string, path: string, opts: { required?: boolean; nonEmpty?: boolean } = {}): string | undefined {
    const v = opts.required ? required(c, o, key, path) : get(o, key);
    if (v === undefined) return undefined;
    if (typeof v !== 'string') {
        c.error(ptr(path, key), `${key} must be a string, not ${kindOf(v)}`);
        return undefined;
    }
    if (opts.nonEmpty && v.length === 0) c.error(ptr(path, key), `${key} must not be empty`);
    return v;
}

function bool(c: Checker, o: Json, key: string, path: string): boolean | undefined {
    const v = get(o, key);
    if (v === undefined) return undefined;
    if (typeof v !== 'boolean') {
        c.error(ptr(path, key), `${key} must be true or false, not ${kindOf(v)}`);
        return undefined;
    }
    return v;
}

interface NumRule {
    required?: boolean;
    integer?: boolean;
    /** Value must be greater than this. */
    above?: number;
    min?: number;
    max?: number;
}

function numValue(c: Checker, v: unknown, path: string, label: string, rule: NumRule = {}): number | undefined {
    if (typeof v !== 'number') {
        c.error(path, `${label} must be a number, not ${kindOf(v)}`);
        return undefined;
    }
    if (!Number.isFinite(v)) return undefined; // reported once by the finite-number scan
    if (rule.integer && !Number.isInteger(v)) c.error(path, `${label} must be an integer (got ${v})`);
    if (rule.above !== undefined && !(v > rule.above)) c.error(path, `${label} must be greater than ${rule.above} (got ${v})`);
    if (rule.min !== undefined && v < rule.min) c.error(path, `${label} must be at least ${rule.min} (got ${v})`);
    if (rule.max !== undefined && v > rule.max) c.error(path, `${label} must be at most ${rule.max} (got ${v})`);
    return v;
}

function num(c: Checker, o: Json, key: string, path: string, rule: NumRule = {}): number | undefined {
    const v = rule.required ? required(c, o, key, path) : get(o, key);
    if (v === undefined) return undefined;
    return numValue(c, v, ptr(path, key), key, rule);
}

/** Length members: positive unless stated. */
const POSITIVE: NumRule = { above: 0 };
const NON_NEGATIVE: NumRule = { min: 0 };

function enumValue(c: Checker, o: Json, key: string, path: string, values: readonly string[], opts: { required?: boolean } = {}): string | undefined {
    const v = opts.required ? required(c, o, key, path) : get(o, key);
    if (v === undefined) return undefined;
    if (typeof v !== 'string') {
        c.error(ptr(path, key), `${key} must be a string, not ${kindOf(v)}`);
        return undefined;
    }
    if (!values.includes(v)) {
        c.warn(ptr(path, key), `unknown ${key} "${v}" (known: ${values.join(', ')}); readers that do not know it fall back to their default`);
    }
    return v;
}

function obj(c: Checker, o: Json, key: string, path: string, opts: { required?: boolean } = {}): Json | undefined {
    const v = opts.required ? required(c, o, key, path) : get(o, key);
    if (v === undefined) return undefined;
    if (!isObj(v)) {
        c.error(ptr(path, key), `${key} must be an object, not ${kindOf(v)}`);
        return undefined;
    }
    return v;
}

function arr(c: Checker, o: Json, key: string, path: string, opts: { required?: boolean } = {}): unknown[] | undefined {
    const v = opts.required ? required(c, o, key, path) : get(o, key);
    if (v === undefined) return undefined;
    if (!Array.isArray(v)) {
        c.error(ptr(path, key), `${key} must be an array, not ${kindOf(v)}`);
        return undefined;
    }
    return v;
}

function numberTuple(c: Checker, v: unknown, path: string, label: string, length: number): number[] | undefined {
    if (!Array.isArray(v) || v.length !== length || !v.every((n) => typeof n === 'number')) {
        c.error(path, `${label} must be an array of ${length} numbers`);
        return undefined;
    }
    return v as number[];
}

function point(c: Checker, o: Json, key: string, path: string): void {
    const v = get(o, key);
    if (v !== undefined) numberTuple(c, v, ptr(path, key), `${key} (a point)`, 2);
}

function box(c: Checker, o: Json, key: string, path: string): void {
    const v = get(o, key);
    if (v === undefined) return;
    const b = numberTuple(c, v, ptr(path, key), `${key} (a box [minX, minY, maxX, maxY])`, 4);
    if (b && (b[0]! > b[2]! || b[1]! > b[3]!)) c.warn(ptr(path, key), `${key} has min greater than max`);
}

function transform(c: Checker, o: Json, key: string, path: string): void {
    const v = get(o, key);
    if (v === undefined) return;
    const m = numberTuple(c, v, ptr(path, key), `${key} ([a, b, c, d, e, f])`, 6);
    if (m && m[0]! * m[3]! - m[1]! * m[2]! === 0) c.warn(ptr(path, key), `${key} is degenerate (its determinant is 0)`);
}

const DIGEST = /^sha256:[0-9a-f]{64}$/;
const RFC3339 = /^\d{4}-\d{2}-\d{2}[Tt]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:[Zz]|[+-]\d{2}:\d{2})$/;
const COLOR = /^#[0-9A-Fa-f]{6}$/;
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

function digest(c: Checker, o: Json, key: string, path: string): string | undefined {
    const v = str(c, o, key, path);
    if (v !== undefined && !DIGEST.test(v)) c.error(ptr(path, key), `${key} must be "sha256:" followed by 64 lowercase hex digits`);
    return v;
}

function dateTime(c: Checker, o: Json, key: string, path: string): string | undefined {
    const v = str(c, o, key, path);
    if (v !== undefined && (!RFC3339.test(v) || !Number.isFinite(Date.parse(v)))) {
        c.error(ptr(path, key), `${key} must be an RFC 3339 date-time, e.g. "2026-11-04T18:30:00Z"`);
    }
    return v;
}

function extensions(c: Checker, o: Json, path: string): void {
    const ext = obj(c, o, 'extensions', path);
    if (!ext) return;
    for (const ns of Object.keys(ext)) {
        if (!isValidNamespace(ns)) {
            c.error(ptr(ptr(path, 'extensions'), ns), `"${ns}" is not a valid namespace (lower-case letters, digits and hyphens in dot-separated segments)`);
        }
    }
}

/** An id (SPEC.md §4.5), unique in `scope` when given. */
function id(c: Checker, o: Json, path: string, what: string, scope?: Map<string, string>): string | undefined {
    const v = required(c, o, 'id', path, `${what} id`);
    if (v === undefined) return undefined;
    const p = ptr(path, 'id');
    if (typeof v !== 'string') {
        c.error(p, `${what} id must be a string, not ${kindOf(v)}`);
        return undefined;
    }
    let length = 0;
    for (const _ of v) length++;
    if (length === 0) c.error(p, `${what} id must not be empty`);
    else if (length > 128) c.error(p, `${what} id must be at most 128 characters (it has ${length})`);
    if (CONTROL.test(v)) c.error(p, `${what} id must not contain control characters`);
    if (scope) {
        const first = scope.get(v);
        if (first !== undefined) c.error(p, `duplicate ${what} id "${v}" (first used at ${first})`);
        else scope.set(v, p);
    }
    return v;
}

/** Report every non-finite number under `root` (in-memory documents can hold NaN or Infinity). */
function scanFinite(c: Checker, root: unknown, base: string): void {
    const stack: [unknown, string][] = [[root, base]];
    let reported = 0;
    while (stack.length > 0) {
        const [value, path] = stack.pop()!;
        if (Array.isArray(value)) {
            for (let i = 0; i < value.length; i++) {
                const item: unknown = value[i];
                if (typeof item === 'number') {
                    if (!Number.isFinite(item) && reported++ < 50) c.error(`${path}/${i}`, `${item} is not a finite number; numbers must be finite`);
                } else if (item !== null && typeof item === 'object') {
                    stack.push([item, `${path}/${i}`]);
                }
            }
        } else if (isObj(value)) {
            for (const [key, member] of Object.entries(value)) {
                if (typeof member === 'number') {
                    if (!Number.isFinite(member) && reported++ < 50) c.error(ptr(path, key), `${member} is not a finite number; numbers must be finite`);
                } else if (member !== null && typeof member === 'object') {
                    stack.push([member, ptr(path, key)]);
                }
            }
        }
    }
    if (reported > 50) c.error(base, `${reported - 50} more non-finite numbers`);
}

// ── Path data ────────────────────────────────────────────────────────

interface Subpath {
    closed: boolean;
}

function pathData(c: Checker, o: Json, key: string, path: string, opts: { required?: boolean } = {}): Subpath[] | undefined {
    const v = opts.required ? required(c, o, key, path) : get(o, key);
    if (v === undefined) return undefined;
    return pathValue(c, v, ptr(path, key), key);
}

function pathValue(c: Checker, v: unknown, path: string, label: string): Subpath[] | undefined {
    if (typeof v !== 'string') {
        c.error(path, `${label} must be path data (a string), not ${kindOf(v)}`);
        return undefined;
    }
    let commands: OefPathCommand[];
    try {
        commands = parsePathData(v);
    } catch (e) {
        c.error(path, `${label} is not valid OEF path data: ${e instanceof OefPathError ? e.message : String(e)}`);
        return undefined;
    }
    const subpaths: Subpath[] = [];
    for (const cmd of commands) {
        if (cmd.type === 'M') subpaths.push({ closed: false });
        else if (cmd.type === 'Z') subpaths[subpaths.length - 1]!.closed = true;
    }
    return subpaths;
}

function requireClosed(c: Checker, subpaths: Subpath[] | undefined, path: string, label: string): void {
    if (!subpaths) return;
    const open = subpaths.map((s, i) => (s.closed ? -1 : i)).filter((i) => i >= 0);
    if (open.length > 0) {
        c.warn(path, `${label} should use closed subpaths (ending in Z); subpath ${open.join(', ')} ${open.length === 1 ? 'is' : 'are'} open`);
    }
}

// ── Stitch programs (SPEC.md §5) ─────────────────────────────────────

interface Refs {
    /** Thread ids (design) or colour layer ids (font). */
    threads: ReadonlySet<string>;
    /** How to name them in messages. */
    word: 'thread' | 'colour layer';
    /** `machine.maxStitchLength`, for the SHOULD check. */
    maxStitchLength?: number;
}

const KNOWN_OPS = ['color', 'stitch', 'jump', 'trim', 'stop', 'sequin'];
const APPLIQUE_ROLES = ['placement', 'tackdown', 'cover'];

interface ProgramRole {
    /** The program is the source of truth (a `stitches` object or stitch glyph), not a cache. */
    source: boolean;
    /** The owner's current digest, for the staleness check. */
    ownerDigest?: () => string | undefined;
}

function program(c: Checker, v: unknown, path: string, refs: Refs, role: ProgramRole): void {
    if (!isObj(v)) {
        c.error(path, `a stitch program must be an object, not ${kindOf(v)}`);
        return;
    }
    const gen = obj(c, v, 'generator', path);
    if (gen) {
        str(c, gen, 'name', ptr(path, 'generator'), { required: true, nonEmpty: true });
        str(c, gen, 'version', ptr(path, 'generator'));
    }
    const source = digest(c, v, 'sourceDigest', path);
    if (role.source) {
        if (source !== undefined) c.warn(ptr(path, 'sourceDigest'), 'this program is the source of truth, not a cache, and should not carry sourceDigest');
    } else if (source === undefined) {
        c.warn(path, 'a cache should carry sourceDigest, so readers can tell when it is stale (SPEC.md §5.4)');
    } else if (DIGEST.test(source) && role.ownerDigest) {
        const current = role.ownerDigest();
        if (current !== undefined && current !== source) {
            c.warn(ptr(path, 'sourceDigest'), 'the cache is stale: sourceDigest does not match its owner; regenerate or remove it');
        }
    }
    extensions(c, v, path);

    // A packed program (SPEC.md §5.5), as found in a package's JSON before it is expanded.
    const packed = get(v, 'packed');
    if (packed !== undefined) {
        if (get(v, 'ops') !== undefined) c.error(path, 'a program has ops or packed, not both');
        const ref = obj(c, v, 'packed', path);
        if (ref) {
            const rp = ptr(path, 'packed');
            str(c, ref, 'part', rp, { required: true, nonEmpty: true });
            num(c, ref, 'offset', rp, { required: true, integer: true, min: 0, max: 0xffffffff });
            num(c, ref, 'length', rp, { required: true, integer: true, min: 0, max: 0xffffffff });
        }
        if (get(v, 'ops') === undefined) return;
    }

    const ops = arr(c, v, 'ops', path, { required: true });
    if (!ops) return;
    const opsPath = ptr(path, 'ops');
    const unknown = new Map<string, { path: string; count: number }>();
    let cx: number | undefined;
    let cy: number | undefined;
    let longReported = false;
    const max = refs.maxStitchLength;
    for (let i = 0; i < ops.length; i++) {
        const op = ops[i];
        const p = `${opsPath}/${i}`;
        if (!isObj(op)) {
            c.error(p, `an op must be an object, not ${kindOf(op)}`);
            continue;
        }
        const name = op.op;
        if (typeof name !== 'string') {
            c.error(ptr(p, 'op'), 'op is required and must be a string');
            continue;
        }
        switch (name) {
            case 'color': {
                const thread = str(c, op, 'thread', p, { required: true });
                if (thread !== undefined && !refs.threads.has(thread)) c.error(ptr(p, 'thread'), `${refs.word} "${thread}" is not defined`);
                break;
            }
            case 'stitch':
            case 'jump':
            case 'sequin': {
                const xy = op.xy;
                if (!Array.isArray(xy)) {
                    c.error(ptr(p, 'xy'), xy === undefined || xy === null ? 'xy is required' : `xy must be an array of numbers, not ${kindOf(xy)}`);
                    break;
                }
                if (xy.length < 2 || xy.length % 2 !== 0) {
                    c.error(ptr(p, 'xy'), `xy must have an even number of entries, at least two (it has ${xy.length})`);
                }
                for (let k = 0; k < xy.length; k++) {
                    if (typeof xy[k] !== 'number') {
                        c.error(`${ptr(p, 'xy')}/${k}`, `xy entries must be numbers, not ${kindOf(xy[k])}`);
                        break;
                    }
                }
                for (let k = 0; k + 1 < xy.length; k += 2) {
                    const x = xy[k] as number;
                    const y = xy[k + 1] as number;
                    if (name === 'stitch' && max !== undefined && !longReported && cx !== undefined && cy !== undefined) {
                        if (Math.hypot(x - cx, y - cy) > max) {
                            c.warn(`${ptr(p, 'xy')}/${k}`, `stitch is longer than machine.maxStitchLength (${max}); writers should not write such stitches`);
                            longReported = true;
                        }
                    }
                    cx = x;
                    cy = y;
                }
                if (name === 'sequin') num(c, op, 'size', p, POSITIVE);
                if (name === 'stitch' && op.applique !== undefined) {
                    if (typeof op.applique !== 'string') c.error(ptr(p, 'applique'), `applique must be a string, not ${kindOf(op.applique)}`);
                    else if (!APPLIQUE_ROLES.includes(op.applique)) {
                        c.warn(ptr(p, 'applique'), `unknown applique "${op.applique}" (known: ${APPLIQUE_ROLES.join(', ')}); readers that do not know it treat the run as ordinary thread`);
                    }
                }
                break;
            }
            case 'trim':
                break;
            case 'stop':
                str(c, op, 'reason', p);
                str(c, op, 'message', p);
                break;
            default: {
                const seen = unknown.get(name);
                if (seen) seen.count++;
                else unknown.set(name, { path: p, count: 1 });
            }
        }
    }
    for (const [name, { path: p, count }] of unknown) {
        c.warn(p, `unknown op "${name}"${count > 1 ? ` (${count} times)` : ''}; readers skip it, so the stitches may not sew as intended`);
    }
}

// ── Shared parameters (SPEC.md §6.2) ─────────────────────────────────

function underlayList(c: Checker, o: Json, key: string, path: string): void {
    const list = arr(c, o, key, path);
    if (!list) return;
    list.forEach((u, i) => {
        const p = `${ptr(path, key)}/${i}`;
        if (!isObj(u)) return c.error(p, `an underlay must be an object, not ${kindOf(u)}`);
        enumValue(c, u, 'type', p, ['center', 'edge', 'zigzag', 'tatami'], { required: true });
        num(c, u, 'inset', p);
        num(c, u, 'spacing', p, POSITIVE);
        num(c, u, 'stitchLength', p, POSITIVE);
        num(c, u, 'angle', p);
    });
}

function compensation(c: Checker, o: Json, key: string, path: string): void {
    const comp = obj(c, o, key, path);
    if (!comp) return;
    const p = ptr(path, key);
    num(c, comp, 'absolute', p);
    num(c, comp, 'percent', p);
    for (const side of ['left', 'right']) {
        const s = obj(c, comp, side, p);
        if (s) {
            num(c, s, 'absolute', ptr(p, side));
            num(c, s, 'percent', ptr(p, side));
        }
    }
}

function tie(c: Checker, o: Json, key: string, path: string): void {
    const t = obj(c, o, key, path);
    if (!t) return;
    const p = ptr(path, key);
    enumValue(c, t, 'type', p, ['none', 'lock', 'backtack'], { required: true });
    num(c, t, 'length', p, POSITIVE);
    num(c, t, 'count', p, { integer: true, min: 0 });
}

function motif(c: Checker, o: Json, key: string, path: string): void {
    const m = obj(c, o, key, path);
    if (!m) return;
    const p = ptr(path, key);
    pathData(c, m, 'path', p, { required: true });
    num(c, m, 'width', p, { ...POSITIVE, required: true });
    num(c, m, 'height', p, { ...POSITIVE, required: true });
    num(c, m, 'gap', p, NON_NEGATIVE);
}

function runParams(c: Checker, params: Json, path: string): void {
    const style = enumValue(c, params, 'style', path, ['running', 'bean', 'manual', 'motif']);
    num(c, params, 'stitchLength', path, POSITIVE);
    const repeats = num(c, params, 'repeats', path, { integer: true, min: 1 });
    if (repeats !== undefined && Number.isInteger(repeats) && repeats >= 1 && repeats % 2 === 0) {
        c.error(ptr(path, 'repeats'), `repeats must be odd (got ${repeats})`);
    }
    motif(c, params, 'motif', path);
    if (style === 'motif' && get(params, 'motif') === undefined) c.warn(path, 'style "motif" needs params.motif');
}

function satinParams(c: Checker, params: Json, path: string): void {
    num(c, params, 'spacing', path, POSITIVE);
    const split = obj(c, params, 'split', path);
    if (split) {
        num(c, split, 'maxLength', ptr(path, 'split'), { ...POSITIVE, required: true });
        enumValue(c, split, 'mode', ptr(path, 'split'), ['staggered', 'random']);
    }
    bool(c, params, 'shortStitching', path);
}

function fillParams(c: Checker, params: Json, path: string): void {
    const pattern = enumValue(c, params, 'pattern', path, ['tatami', 'contour', 'spiral', 'radial', 'stipple', 'motif']);
    num(c, params, 'angle', path);
    num(c, params, 'spacing', path, POSITIVE);
    num(c, params, 'stitchLength', path, POSITIVE);
    num(c, params, 'rowOffset', path, { min: 0, max: 1 });
    num(c, params, 'minStitchLength', path, NON_NEGATIVE);
    const gradient = obj(c, params, 'gradient', path);
    if (gradient) {
        num(c, gradient, 'from', ptr(path, 'gradient'), { ...POSITIVE, required: true });
        num(c, gradient, 'to', ptr(path, 'gradient'), { ...POSITIVE, required: true });
        num(c, gradient, 'angle', ptr(path, 'gradient'));
    }
    motif(c, params, 'motif', path);
    if (pattern === 'motif' && get(params, 'motif') === undefined) c.warn(path, 'pattern "motif" needs params.motif');
}

function appliqueParams(c: Checker, params: Json, path: string): void {
    const stage = (key: string, check: (s: Json, p: string) => void): void => {
        const v = get(params, key);
        if (v === undefined || v === false) return;
        if (!isObj(v)) return c.error(ptr(path, key), `${key} must be an object, or false to leave the stage out`);
        check(v, ptr(path, key));
    };
    stage('placement', (s, p) => num(c, s, 'stitchLength', p, POSITIVE));
    stage('tackDown', (s, p) => {
        enumValue(c, s, 'style', p, ['running', 'zigzag', 'e-stitch']);
        num(c, s, 'width', p, POSITIVE);
        num(c, s, 'spacing', p, POSITIVE);
        num(c, s, 'inset', p);
    });
    stage('cover', (s, p) => {
        enumValue(c, s, 'style', p, ['satin', 'e-stitch', 'bean']);
        num(c, s, 'width', p, POSITIVE);
        num(c, s, 'spacing', p, POSITIVE);
    });
    enumValue(c, params, 'stops', path, ['placement', 'none']);
}

/** `defaults` (SPEC.md §6.9). */
function defaults(c: Checker, o: Json, key: string, path: string): void {
    const d = obj(c, o, key, path);
    if (!d) return;
    const p = ptr(path, key);
    const run = obj(c, d, 'run', p);
    if (run) runParams(c, run, ptr(p, 'run'));
    const satin = obj(c, d, 'satin', p);
    if (satin) {
        satinParams(c, satin, ptr(p, 'satin'));
        underlayList(c, satin, 'underlay', ptr(p, 'satin'));
        compensation(c, satin, 'compensation', ptr(p, 'satin'));
    }
    const fill = obj(c, d, 'fill', p);
    if (fill) {
        fillParams(c, fill, ptr(p, 'fill'));
        underlayList(c, fill, 'underlay', ptr(p, 'fill'));
        compensation(c, fill, 'compensation', ptr(p, 'fill'));
    }
    const applique = obj(c, d, 'applique', p);
    if (applique) appliqueParams(c, applique, ptr(p, 'applique'));
    tie(c, d, 'tieIn', p);
    tie(c, d, 'tieOut', p);
}

// ── Objects (SPEC.md §6) ─────────────────────────────────────────────

const OBJECT_TYPES = ['run', 'satin', 'fill', 'applique', 'lettering', 'stitches', 'group'];
const NEEDS_THREAD = new Set(['run', 'satin', 'fill', 'applique']);

interface ObjectScope extends Refs {
    /** Object ids seen in this scope (a design, or one glyph). */
    ids: Map<string, string>;
    /** Design thread ids, for lettering `layerThreads` and `letters` (absent in a font). */
    designThreads?: ReadonlySet<string>;
    /** Inside a group: such objects must not carry caches (SPEC.md §5.4). */
    nested?: boolean;
}

function objectList(c: Checker, list: unknown[], path: string, scope: ObjectScope): void {
    for (let i = 0; i < list.length; i++) object(c, list[i], `${path}/${i}`, scope);
}

/**
 * Whether any object in the list (at any depth) has a packed program. A
 * digest is over the expanded program (SPEC.md §5.5), so it cannot be
 * computed from such a document until it is expanded.
 */
function containsPacked(list: unknown): boolean {
    if (!Array.isArray(list)) return false;
    return list.some(
        (o) => isObj(o) && ((isObj(o.stitches) && get(o.stitches, 'packed') !== undefined) || containsPacked(o.children)),
    );
}

function safeDigest(compute: () => string): string | undefined {
    try {
        return compute();
    } catch {
        return undefined;
    }
}

function object(c: Checker, o: unknown, path: string, scope: ObjectScope): void {
    if (!isObj(o)) return c.error(path, `an object must be a JSON object, not ${kindOf(o)}`);
    id(c, o, path, 'object', scope.ids);
    const type = str(c, o, 'type', path, { required: true });
    str(c, o, 'name', path);
    const thread = str(c, o, 'thread', path);
    if (thread !== undefined && !scope.threads.has(thread)) c.error(ptr(path, 'thread'), `${scope.word} "${thread}" is not defined`);
    if (thread === undefined && type !== undefined && NEEDS_THREAD.has(type) && get(o, 'thread') === undefined) {
        c.error(ptr(path, 'thread'), `thread is required for a ${type} object`);
    }
    for (const flag of ['hidden', 'locked', 'trimAfter', 'stopBefore']) bool(c, o, flag, path);
    transform(c, o, 'transform', path);
    point(c, o, 'entry', path);
    point(c, o, 'exit', path);
    tie(c, o, 'tieIn', path);
    tie(c, o, 'tieOut', path);
    underlayList(c, o, 'underlay', path);
    compensation(c, o, 'compensation', path);
    const params = obj(c, o, 'params', path);
    extensions(c, o, path);

    const stitches = get(o, 'stitches');
    if (type === 'stitches') {
        if (stitches === undefined) c.error(ptr(path, 'stitches'), 'a stitches object requires its stitches program');
        else program(c, stitches, ptr(path, 'stitches'), scope, { source: true });
    } else if (stitches !== undefined) {
        if (scope.nested) {
            c.error(
                ptr(path, 'stitches'),
                'an object nested in a group must not carry cached stitches (SPEC.md §5.4); put the cache on the top-level group',
            );
        }
        program(c, stitches, ptr(path, 'stitches'), scope, {
            source: false,
            ownerDigest: () => (containsPacked(o.children) ? undefined : safeDigest(() => objectDigest(o))),
        });
    }

    const pp = ptr(path, 'params');
    switch (type) {
        case undefined:
            break;
        case 'run':
            pathData(c, o, 'path', path, { required: true });
            if (params) runParams(c, params, pp);
            break;
        case 'satin':
            satin(c, o, path);
            if (params) satinParams(c, params, pp);
            break;
        case 'fill': {
            requireClosed(c, pathData(c, o, 'shape', path, { required: true }), ptr(path, 'shape'), 'a fill shape');
            enumValue(c, o, 'fillRule', path, ['evenodd', 'nonzero']);
            if (params) fillParams(c, params, pp);
            break;
        }
        case 'applique':
            requireClosed(c, pathData(c, o, 'shape', path, { required: true }), ptr(path, 'shape'), 'an appliqué shape');
            if (params) appliqueParams(c, params, pp);
            break;
        case 'lettering':
            lettering(c, o, path, scope);
            break;
        case 'stitches':
            break;
        case 'group': {
            if (thread !== undefined) c.warn(ptr(path, 'thread'), 'a group has no thread of its own; set the thread on its children');
            const children = arr(c, o, 'children', path, { required: true });
            if (children) objectList(c, children, ptr(path, 'children'), { ...scope, nested: true });
            break;
        }
        default:
            if (!OBJECT_TYPES.includes(type)) {
                c.warn(ptr(path, 'type'), `unknown object type "${type}"; readers sew its cached stitches or skip it, and editors keep it`);
            }
    }
}

function satin(c: Checker, o: Json, path: string): void {
    const rails = get(o, 'rails');
    const centerline = get(o, 'centerline');
    if (rails !== undefined) {
        const p = ptr(path, 'rails');
        if (!Array.isArray(rails) || rails.length !== 2) {
            c.error(p, 'rails must be an array of exactly two paths');
        } else {
            rails.forEach((rail, i) => {
                const sub = pathValue(c, rail, `${p}/${i}`, `rail ${i}`);
                if (sub && (sub.length !== 1 || sub[0]!.closed)) c.warn(`${p}/${i}`, `rail ${i} should be one open path`);
            });
        }
        const rungs = arr(c, o, 'rungs', path);
        rungs?.forEach((r, i) => numberTuple(c, r, `${ptr(path, 'rungs')}/${i}`, 'a rung ([x1, y1, x2, y2])', 4));
    } else if (get(o, 'rungs') !== undefined) {
        c.warn(ptr(path, 'rungs'), 'rungs only apply to a satin with rails');
    }
    if (centerline !== undefined) {
        const sub = pathValue(c, centerline, ptr(path, 'centerline'), 'centerline');
        if (sub && (sub.length !== 1 || sub[0]!.closed)) c.warn(ptr(path, 'centerline'), 'centerline should be one open path');
        num(c, o, 'width', path, { ...POSITIVE, required: true });
    }
    if (rails === undefined && centerline === undefined) {
        c.error(path, 'a satin needs either rails (two paths) or a centerline and width');
    } else if (rails !== undefined && centerline !== undefined) {
        c.warn(path, 'a satin should have rails or a centerline, not both');
    }
}

function lettering(c: Checker, o: Json, path: string, scope: ObjectScope): void {
    const text = str(c, o, 'text', path, { required: true });
    const font = obj(c, o, 'font', path, { required: true });
    if (font) {
        const fp = ptr(path, 'font');
        str(c, font, 'family', fp, { required: true, nonEmpty: true });
        str(c, font, 'style', fp);
        str(c, font, 'uri', fp);
        digest(c, font, 'digest', fp);
    }
    num(c, o, 'size', path, { ...POSITIVE, required: true });
    const layout = obj(c, o, 'layout', path);
    if (layout) {
        const lp = ptr(path, 'layout');
        const kind = enumValue(c, layout, 'kind', lp, ['line', 'arc', 'path']);
        enumValue(c, layout, 'align', lp, ['start', 'center', 'end']);
        point(c, layout, 'origin', lp);
        num(c, layout, 'angle', lp);
        const radius = num(c, layout, 'radius', lp);
        if (kind === 'arc' && radius === 0) c.error(ptr(lp, 'radius'), 'an arc radius must not be 0');
        if (kind === 'arc' && get(layout, 'radius') === undefined) c.error(ptr(lp, 'radius'), 'radius is required for an arc layout');
        pathData(c, layout, 'path', lp, { required: kind === 'path' });
        for (const k of ['letterSpacing', 'wordSpacing', 'lineSpacing']) num(c, layout, k, lp);
        bool(c, layout, 'kerning', lp);
    }
    const threads = scope.designThreads ?? scope.threads;
    const letters = arr(c, o, 'letters', path);
    if (letters) {
        const count = text === undefined ? Infinity : [...text].length;
        letters.forEach((l, i) => {
            const p = `${ptr(path, 'letters')}/${i}`;
            if (!isObj(l)) return c.error(p, `a letter override must be an object, not ${kindOf(l)}`);
            const index = num(c, l, 'index', p, { required: true, integer: true, min: 0 });
            if (index !== undefined && index >= count) c.warn(ptr(p, 'index'), `index ${index} is past the end of the text (${count} code points)`);
            point(c, l, 'offset', p);
            num(c, l, 'rotate', p);
            num(c, l, 'scale', p, POSITIVE);
            const t = str(c, l, 'thread', p);
            if (t !== undefined && !threads.has(t)) c.error(ptr(p, 'thread'), `${scope.word} "${t}" is not defined`);
        });
    }
    const layerThreads = obj(c, o, 'layerThreads', path);
    if (layerThreads) {
        for (const [layer, t] of Object.entries(layerThreads)) {
            const p = ptr(ptr(path, 'layerThreads'), layer);
            if (typeof t !== 'string') c.error(p, `layerThreads values must be thread ids, not ${kindOf(t)}`);
            else if (!threads.has(t)) c.error(p, `${scope.word} "${t}" is not defined`);
        }
    }
    defaults(c, o, 'defaults', path);
    if (get(o, 'stitches') === undefined) c.warn(path, 'a lettering object should carry cached stitches: a reader may not have the font');
}

// ── Threads (SPEC.md §4.6) ───────────────────────────────────────────

function threadList(c: Checker, list: unknown[], path: string, word: 'thread' | 'colour layer'): Set<string> {
    const scope = new Map<string, string>();
    list.forEach((t, i) => {
        const p = `${path}/${i}`;
        if (!isObj(t)) return c.error(p, `a ${word} must be an object, not ${kindOf(t)}`);
        id(c, t, p, word, scope);
        const color = str(c, t, 'color', p, { required: true });
        if (color !== undefined && !COLOR.test(color)) c.error(ptr(p, 'color'), `color must be "#RRGGBB" (got "${color}")`);
        for (const k of ['name', 'brand', 'line', 'code', 'material']) str(c, t, k, p);
        num(c, t, 'weight', p, POSITIVE);
        num(c, t, 'needle', p, { integer: true, min: 1 });
        extensions(c, t, p);
    });
    return new Set(scope.keys());
}

// ── Design documents (SPEC.md §8) ────────────────────────────────────

/** Check a `design.json` document. */
export function validateDesignDocument(doc: unknown): OefIssue[] {
    const viaCore = coreValidate('oef.validateDesignDocument', doc);
    if (viaCore) return viaCore;
    const c = new Checker();
    if (!isObj(doc)) {
        c.error('', `design.json must hold a JSON object, not ${kindOf(doc)}`);
        return c.issues;
    }
    scanFinite(c, doc, '');
    num(c, doc, 'unitsPerMm', '', { ...POSITIVE, required: true });
    const threadArray = arr(c, doc, 'threads', '', { required: true });
    const threads = threadArray ? threadList(c, threadArray, '/threads', 'thread') : new Set<string>();

    const hoop = obj(c, doc, 'hoop', '');
    if (hoop) {
        num(c, hoop, 'width', '/hoop', { ...POSITIVE, required: true });
        num(c, hoop, 'height', '/hoop', { ...POSITIVE, required: true });
        str(c, hoop, 'id', '/hoop');
        str(c, hoop, 'name', '/hoop');
        enumValue(c, hoop, 'shape', '/hoop', ['rectangle', 'oval', 'circle', 'other']);
        num(c, hoop, 'rotation', '/hoop');
    }
    box(c, doc, 'bounds', '');
    const fabric = obj(c, doc, 'fabric', '');
    if (fabric) {
        enumValue(c, fabric, 'type', '/fabric', ['woven', 'knit', 'terry', 'fleece', 'leather', 'cap', 'other']);
        str(c, fabric, 'name', '/fabric');
        str(c, fabric, 'notes', '/fabric');
    }
    const stabilizer = obj(c, doc, 'stabilizer', '');
    if (stabilizer) {
        enumValue(c, stabilizer, 'type', '/stabilizer', ['cutaway', 'tearaway', 'washaway', 'heat-away', 'none', 'other']);
        str(c, stabilizer, 'name', '/stabilizer');
    }
    const machine = obj(c, doc, 'machine', '');
    let maxStitchLength: number | undefined;
    if (machine) {
        maxStitchLength = num(c, machine, 'maxStitchLength', '/machine', POSITIVE);
        num(c, machine, 'minStitchLength', '/machine', NON_NEGATIVE);
        num(c, machine, 'trimJumpLength', '/machine', NON_NEGATIVE);
        num(c, machine, 'needles', '/machine', { integer: true, min: 1 });
    }
    defaults(c, doc, 'defaults', '');
    extensions(c, doc, '');

    const scope: ObjectScope = { threads, word: 'thread', ids: new Map(), designThreads: threads, maxStitchLength };
    const objects = arr(c, doc, 'objects', '', { required: true });
    if (objects) objectList(c, objects, '/objects', scope);
    const stitches = get(doc, 'stitches');
    if (stitches !== undefined) {
        program(c, stitches, '/stitches', scope, {
            source: false,
            ownerDigest: () =>
                Array.isArray(doc.objects) && !containsPacked(doc.objects)
                    ? safeDigest(() => designDigest(doc as unknown as Parameters<typeof designDigest>[0]))
                    : undefined,
        });
    }
    return c.issues;
}

// ── Font documents (SPEC.md §9) ──────────────────────────────────────

/** Check a `font.json` document. */
export function validateFontDocument(doc: unknown): OefIssue[] {
    const viaCore = coreValidate('oef.validateFontDocument', doc);
    if (viaCore) return viaCore;
    const c = new Checker();
    if (!isObj(doc)) {
        c.error('', `font.json must hold a JSON object, not ${kindOf(doc)}`);
        return c.issues;
    }
    scanFinite(c, doc, '');
    num(c, doc, 'unitsPerMm', '', { ...POSITIVE, required: true });
    str(c, doc, 'family', '', { required: true, nonEmpty: true });
    for (const k of ['style', 'fullName', 'version']) str(c, doc, k, '');
    const kind = enumValue(c, doc, 'kind', '', ['object', 'stitch', 'hybrid'], { required: true });

    const metrics = obj(c, doc, 'metrics', '', { required: true });
    if (metrics) {
        num(c, metrics, 'referenceHeight', '/metrics', { ...POSITIVE, required: true });
        for (const k of ['capHeight', 'xHeight', 'ascender', 'descender', 'lineGap']) {
            const v = num(c, metrics, k, '/metrics');
            if (v !== undefined && v < 0) c.error(ptr('/metrics', k), `${k} must not be negative: metrics are distances from the baseline (got ${v})`);
        }
    }
    const sizes = obj(c, doc, 'sizes', '');
    if (sizes) {
        const min = num(c, sizes, 'min', '/sizes', POSITIVE);
        const max = num(c, sizes, 'max', '/sizes', POSITIVE);
        const rec = num(c, sizes, 'recommended', '/sizes', POSITIVE);
        if (min !== undefined && max !== undefined && min > max) c.warn('/sizes', 'sizes.min is greater than sizes.max');
        if (rec !== undefined && ((min !== undefined && rec < min) || (max !== undefined && rec > max))) {
            c.warn('/sizes/recommended', 'sizes.recommended is outside min..max');
        }
    }

    const sizeIds = new Map<string, string>();
    const stitchSizes = arr(c, doc, 'stitchSizes', '');
    // A font with `lettering` (SPEC.md §9.9) may leave its portable form out (an internal copy).
    if (stitchSizes === undefined && (kind === 'stitch' || kind === 'hybrid') && get(doc, 'stitchSizes') === undefined && get(doc, 'lettering') === undefined) {
        c.error('/stitchSizes', `stitchSizes is required for a ${kind} font`);
    }
    stitchSizes?.forEach((s, i) => {
        const p = `/stitchSizes/${i}`;
        if (!isObj(s)) return c.error(p, `a stitch size must be an object, not ${kindOf(s)}`);
        id(c, s, p, 'stitch size', sizeIds);
        num(c, s, 'height', p, { ...POSITIVE, required: true });
        str(c, s, 'label', p);
        const range = get(s, 'scaleRange');
        if (range !== undefined) {
            const r = numberTuple(c, range, ptr(p, 'scaleRange'), 'scaleRange ([min, max])', 2);
            if (r && Number.isFinite(r[0]) && Number.isFinite(r[1])) {
                if (!(r[0]! > 0)) c.error(ptr(p, 'scaleRange'), 'scaleRange values must be greater than 0');
                else if (r[0]! > r[1]!) c.error(ptr(p, 'scaleRange'), `scaleRange min (${r[0]}) is greater than max (${r[1]})`);
                else if (r[0]! > 1 || r[1]! < 1) c.warn(ptr(p, 'scaleRange'), 'scaleRange should include 1, the size the set was digitized at');
            }
        }
    });

    const spacing = obj(c, doc, 'spacing', '');
    if (spacing) {
        num(c, spacing, 'letter', '/spacing');
        num(c, spacing, 'word', '/spacing', NON_NEGATIVE);
        num(c, spacing, 'line', '/spacing', POSITIVE);
    }

    const threadArray = arr(c, doc, 'threads', '', { required: true });
    if (threadArray && threadArray.length === 0) c.error('/threads', 'a font needs at least one colour layer in threads');
    const layers = threadArray ? threadList(c, threadArray, '/threads', 'colour layer') : new Set<string>();

    defaults(c, doc, 'defaults', '');
    const overrides = arr(c, doc, 'sizeOverrides', '');
    let previousMax = -Infinity;
    overrides?.forEach((o, i) => {
        const p = `/sizeOverrides/${i}`;
        if (!isObj(o)) return c.error(p, `a size override must be an object, not ${kindOf(o)}`);
        const maxSize = num(c, o, 'maxSize', p, { ...POSITIVE, required: true });
        if (get(o, 'defaults') === undefined) c.error(ptr(p, 'defaults'), 'defaults is required');
        defaults(c, o, 'defaults', p);
        if (maxSize !== undefined) {
            if (maxSize < previousMax) c.warn(ptr(p, 'maxSize'), 'sizeOverrides should be sorted by maxSize, ascending');
            previousMax = maxSize;
        }
    });

    const joins = obj(c, doc, 'joins', '');
    if (joins) {
        const type = enumValue(c, joins, 'type', '/joins', ['none', 'run', 'touch']);
        const len = num(c, joins, 'stitchLength', '/joins', POSITIVE);
        if (type === 'run' && len === undefined && get(joins, 'stitchLength') === undefined) c.warn('/joins', 'joins of type "run" should set stitchLength');
    }
    const fallbacks = obj(c, doc, 'fallbacks', '');
    if (fallbacks) bool(c, fallbacks, 'case', '/fallbacks');
    extensions(c, doc, '');

    // Glyphs
    const glyphIds = new Map<string, string>();
    const codePoints = new Map<number, string>();
    const forms: [string, string, string][] = []; // [of, path, own id]
    const glyphs = arr(c, doc, 'glyphs', '', { required: true }) ?? [];
    glyphs.forEach((g, i) => {
        const p = `/glyphs/${i}`;
        if (!isObj(g)) return c.error(p, `a glyph must be an object, not ${kindOf(g)}`);
        const gid = id(c, g, p, 'glyph', glyphIds);
        const unicode = arr(c, g, 'unicode', p, { required: true });
        if (unicode) {
            const own = new Set<number>();
            unicode.forEach((cp, k) => {
                const up = `${ptr(p, 'unicode')}/${k}`;
                if (typeof cp !== 'number' || !Number.isInteger(cp) || cp < 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) {
                    return c.error(up, `unicode entries must be Unicode scalar values (integers 0..0x10FFFF, not surrogates), not ${JSON.stringify(cp)}`);
                }
                if (own.has(cp)) return c.warn(up, `${hexCp(cp)} is listed twice in this glyph`);
                own.add(cp);
                const other = codePoints.get(cp);
                if (other !== undefined) c.error(up, `${hexCp(cp)} is also mapped by the glyph at ${other}; a code point must map to one glyph`);
                else codePoints.set(cp, p);
            });
        }
        str(c, g, 'name', p);
        const form = obj(c, g, 'form', p);
        if (form) {
            const of = str(c, form, 'of', ptr(p, 'form'), { required: true });
            str(c, form, 'kind', ptr(p, 'form'), { required: true });
            if (of !== undefined) forms.push([of, ptr(ptr(p, 'form'), 'of'), gid ?? '']);
        }
        const hasObjects = get(g, 'objects') !== undefined;
        const hasStitches = get(g, 'stitches') !== undefined;
        num(c, g, 'advance', p, { required: hasObjects });
        box(c, g, 'bounds', p);
        point(c, g, 'entry', p);
        point(c, g, 'exit', p);
        extensions(c, g, p);

        if (kind === 'stitch' && hasObjects) c.error(ptr(p, 'objects'), 'a font of kind "stitch" must not have object glyphs; use kind "hybrid"');
        if (kind === 'object' && hasStitches) c.error(ptr(p, 'stitches'), 'a font of kind "object" must not have stitch glyphs; use kind "hybrid"');

        const objects = arr(c, g, 'objects', p);
        if (objects) objectList(c, objects, ptr(p, 'objects'), { threads: layers, word: 'colour layer', ids: new Map() });

        const sets = arr(c, g, 'stitches', p);
        if (sets) {
            const seen = new Map<string, string>();
            sets.forEach((s, k) => {
                const sp = `${ptr(p, 'stitches')}/${k}`;
                if (!isObj(s)) return c.error(sp, `a stitch set must be an object, not ${kindOf(s)}`);
                const size = str(c, s, 'size', sp, { required: true });
                if (size !== undefined) {
                    if (!sizeIds.has(size)) c.error(ptr(sp, 'size'), `stitch size "${size}" is not defined in stitchSizes`);
                    const first = seen.get(size);
                    if (first !== undefined) c.error(ptr(sp, 'size'), `this glyph already has a stitch set for size "${size}" (${first})`);
                    else seen.set(size, sp);
                }
                num(c, s, 'advance', sp, { required: true });
                box(c, s, 'bounds', sp);
                point(c, s, 'entry', sp);
                point(c, s, 'exit', sp);
                extensions(c, s, sp);
                const prog = required(c, s, 'program', sp);
                if (prog !== undefined) program(c, prog, ptr(sp, 'program'), { threads: layers, word: 'colour layer' }, { source: true });
            });
            const missing = [...sizeIds.keys()].filter((s) => !seen.has(s));
            if (missing.length > 0 && sets.length > 0) {
                c.warn(ptr(p, 'stitches'), `glyph should have a stitch set for every stitch size; missing ${missing.map((m) => `"${m}"`).join(', ')}`);
            }
        }
    });
    for (const [of, p, own] of forms) {
        if (!glyphIds.has(of)) c.error(p, `form.of names glyph "${of}", which does not exist`);
        else if (of === own) c.warn(p, 'a glyph should not be a form of itself');
    }

    const kerning = obj(c, doc, 'kerning', '');
    if (kerning) {
        const pairs = arr(c, kerning, 'pairs', '/kerning', { required: true });
        pairs?.forEach((pair, i) => {
            const p = `/kerning/pairs/${i}`;
            if (!Array.isArray(pair) || pair.length !== 3 || typeof pair[0] !== 'string' || typeof pair[1] !== 'string' || typeof pair[2] !== 'number') {
                return c.error(p, 'a kerning pair must be [leftGlyphId, rightGlyphId, value]');
            }
            for (const k of [0, 1]) {
                if (!glyphIds.has(pair[k] as string)) c.error(`${p}/${k}`, `kerning names glyph "${pair[k] as string}", which does not exist`);
            }
        });
    }
    return c.issues;
}

function hexCp(cp: number): string {
    return `U+${cp.toString(16).toUpperCase().padStart(4, '0')}`;
}

// ── Manifest (SPEC.md §2.4) ──────────────────────────────────────────

const PART_ROLES = ['document', 'metadata', 'thumbnail', 'preview', 'asset', 'stitches', 'geometry', 'extension'];

/** Check a `manifest.json` object. */
export function validateManifest(manifest: unknown): OefIssue[] {
    const viaCore = coreValidate('oef.validateManifest', manifest);
    if (viaCore) return viaCore;
    const c = new Checker();
    if (!isObj(manifest)) {
        c.error('', `manifest.json must hold a JSON object, not ${kindOf(manifest)}`);
        return c.issues;
    }
    scanFinite(c, manifest, '');
    const version = str(c, manifest, 'oef', '', { required: true });
    if (version !== undefined) {
        const m = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/.exec(version);
        if (!m) c.error('/oef', `oef must be a version "<major>.<minor>" (got "${version}")`);
        else if (Number(m[1]) !== 0) c.error('/oef', `OEF ${version} is not a version this validator implements (${OEF_VERSION})`);
        else if (version !== OEF_VERSION) c.warn('/oef', `OEF ${version} is not ${OEF_VERSION}, the version this validator implements`);
    }
    const type = get(manifest, 'type');
    if (type === undefined) c.error('/type', 'type is required');
    else if (type !== 'design' && type !== 'font') c.error('/type', `type must be "design" or "font" (got ${JSON.stringify(type)})`);
    const document = str(c, manifest, 'document', '', { required: true });
    const documentPath = type === 'design' || type === 'font' ? OEF_DOCUMENT_PATH[type] : undefined;
    if (document !== undefined && documentPath !== undefined && document !== documentPath) {
        c.error('/document', `document must be "${documentPath}" for a ${type as string} package (got "${document}")`);
    }
    const generator = obj(c, manifest, 'generator', '', { required: true });
    if (generator) {
        str(c, generator, 'name', '/generator', { required: true, nonEmpty: true });
        str(c, generator, 'version', '/generator');
        str(c, generator, 'url', '/generator');
    }
    const created = dateTime(c, manifest, 'created', '');
    const modified = dateTime(c, manifest, 'modified', '');
    if (created && modified && Date.parse(modified) < Date.parse(created)) c.warn('/modified', 'modified is earlier than created');

    const parts = arr(c, manifest, 'parts', '', { required: true });
    if (parts) {
        const paths = new Map<string, string>();
        let sawMetadata = false;
        let sawDocument = false;
        parts.forEach((part, i) => {
            const p = `/parts/${i}`;
            if (!isObj(part)) return c.error(p, `a part entry must be an object, not ${kindOf(part)}`);
            const path = str(c, part, 'path', p, { required: true });
            const mediaType = str(c, part, 'mediaType', p, { required: true, nonEmpty: true });
            const role = enumValue(c, part, 'role', p, PART_ROLES, { required: true });
            const ns = str(c, part, 'namespace', p);
            if (role === PACKED_STITCHES_ROLE && mediaType !== undefined && mediaType !== PACKED_STITCHES_MEDIA_TYPE) {
                c.warn(ptr(p, 'mediaType'), `a stitches part should have media type ${PACKED_STITCHES_MEDIA_TYPE}`);
            }
            if (path !== undefined) {
                const problem = zipNameProblem(path);
                if (problem) c.error(ptr(p, 'path'), `path "${path}" is not a valid entry name: it ${problem}`);
                if (path === 'mimetype' || path === 'manifest.json') c.error(ptr(p, 'path'), `"${path}" must not be listed in parts`);
                const first = paths.get(path);
                if (first !== undefined) c.error(ptr(p, 'path'), `"${path}" is listed twice (first at ${first})`);
                else paths.set(path, ptr(p, 'path'));
                if (path === 'metadata.json') sawMetadata = true;
                if (path === documentPath) sawDocument = true;
            }
            if (role === 'metadata' && path !== undefined && path !== 'metadata.json') c.error(ptr(p, 'role'), 'role "metadata" is for metadata.json');
            if (role === 'document' && path !== undefined && documentPath !== undefined && path !== documentPath) {
                c.error(ptr(p, 'role'), `role "document" is for ${documentPath}`);
            }
            if (role === 'extension') {
                if (ns === undefined) c.error(ptr(p, 'namespace'), 'an extension part needs its namespace');
                else {
                    if (!isValidNamespace(ns)) c.error(ptr(p, 'namespace'), `"${ns}" is not a valid namespace`);
                    if (path !== undefined && namespaceFromPath(path) !== ns) c.error(ptr(p, 'path'), `an extension part for "${ns}" must be stored under extensions/${ns}/`);
                }
            }
        });
        if (!sawMetadata) c.error('/parts', 'parts must list metadata.json');
        if (documentPath !== undefined && !sawDocument) c.error('/parts', `parts must list ${documentPath}`);
    }

    const used = namespaceList(c, manifest, 'extensionsUsed');
    const req = namespaceList(c, manifest, 'extensionsRequired');
    if (req && req.length > 0) {
        c.warn('/extensionsRequired', 'writers should keep extensionsRequired empty: an OEF file should sew correctly in any conforming reader');
        req.forEach((ns, i) => {
            if (!used?.includes(ns)) c.warn(`/extensionsRequired/${i}`, `"${ns}" is required but not listed in extensionsUsed`);
        });
    }
    return c.issues;
}

function namespaceList(c: Checker, o: Json, key: string): string[] | undefined {
    const list = arr(c, o, key, '');
    if (!list) return undefined;
    const out: string[] = [];
    list.forEach((ns, i) => {
        if (typeof ns !== 'string') return c.error(`/${key}/${i}`, `${key} entries must be strings`);
        if (!isValidNamespace(ns)) c.error(`/${key}/${i}`, `"${ns}" is not a valid namespace`);
        if (out.includes(ns)) c.warn(`/${key}/${i}`, `"${ns}" is listed twice`);
        out.push(ns);
    });
    return out;
}

// ── Metadata (SPEC.md §3) ────────────────────────────────────────────

/** Check a `metadata.json` object. */
export function validateMetadata(metadata: unknown): OefIssue[] {
    const viaCore = coreValidate('oef.validateMetadata', metadata);
    if (viaCore) return viaCore;
    const c = new Checker();
    if (!isObj(metadata)) {
        c.error('', `metadata.json must hold a JSON object, not ${kindOf(metadata)}`);
        return c.issues;
    }
    scanFinite(c, metadata, '');
    for (const k of ['title', 'description', 'copyright']) str(c, metadata, k, '');
    const language = str(c, metadata, 'language', '');
    if (language !== undefined && !/^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/.test(language)) {
        c.warn('/language', `"${language}" does not look like a BCP 47 language tag`);
    }
    arr(c, metadata, 'keywords', '')?.forEach((k, i) => {
        if (typeof k !== 'string') c.error(`/keywords/${i}`, 'keywords must be strings');
    });
    arr(c, metadata, 'authors', '')?.forEach((a, i) => {
        const p = `/authors/${i}`;
        if (!isObj(a)) return c.error(p, `an author must be an object, not ${kindOf(a)}`);
        str(c, a, 'name', p, { required: true, nonEmpty: true });
        for (const k of ['role', 'url', 'email']) str(c, a, k, p);
    });
    const license = obj(c, metadata, 'license', '');
    if (license) {
        const spdx = str(c, license, 'spdx', '/license');
        const name = str(c, license, 'name', '/license');
        const url = str(c, license, 'url', '/license');
        const text = str(c, license, 'text', '/license');
        if (spdx === undefined && name === undefined) c.warn('/license', 'a licence should give spdx, or a name with url and/or text');
        else if (spdx === undefined && url === undefined && text === undefined) c.warn('/license', 'a licence with no SPDX id should give its url and/or text');
    }
    const permissions = obj(c, metadata, 'permissions', '');
    if (permissions) {
        for (const k of ['commercialUse', 'modification', 'conversion', 'redistribution']) bool(c, permissions, k, '/permissions');
        str(c, permissions, 'notes', '/permissions');
    }
    arr(c, metadata, 'provenance', '')?.forEach((e, i) => {
        const p = `/provenance/${i}`;
        if (!isObj(e)) return c.error(p, `a provenance entry must be an object, not ${kindOf(e)}`);
        str(c, e, 'action', p, { required: true, nonEmpty: true });
        dateTime(c, e, 'date', p);
        const tool = obj(c, e, 'tool', p);
        if (tool) {
            str(c, tool, 'name', ptr(p, 'tool'), { required: true, nonEmpty: true });
            str(c, tool, 'version', ptr(p, 'tool'));
            str(c, tool, 'url', ptr(p, 'tool'));
        }
        const from = obj(c, e, 'from', p);
        if (from) {
            const fp = ptr(p, 'from');
            const format = str(c, from, 'format', fp, { required: true, nonEmpty: true });
            if (format !== undefined && format !== format.toLowerCase()) c.warn(ptr(fp, 'format'), 'format should be the lower-case file extension');
            str(c, from, 'name', fp);
            num(c, from, 'size', fp, { integer: true, min: 0 });
            const sha = str(c, from, 'sha256', fp);
            if (sha !== undefined && !/^[0-9a-f]{64}$/.test(sha)) c.error(ptr(fp, 'sha256'), 'sha256 must be 64 lowercase hex digits');
        }
        str(c, e, 'notes', p);
    });
    const source = obj(c, metadata, 'source', '');
    if (source) for (const k of ['url', 'sku', 'name']) str(c, source, k, '/source');
    extensions(c, metadata, '');
    return c.issues;
}

// ── Packages ─────────────────────────────────────────────────────────

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/**
 * Check a whole package: manifest, metadata and document, and that they
 * agree with each other and with the package's parts. Each issue's `part`
 * names the part its path points into.
 */
export function validatePackage(pkg: OefPackage): OefIssue[] {
    // A native implementation does the work when a host installed one (backend.ts); the TypeScript below is its reference and fallback.
    const forCore = modelCore('oef.validatePackage') ? packageForCore(pkg) : null;
    const viaCore = forCore ? coreResult('oef.validatePackage', { data: forCore.data }, forCore.blobs) : null;
    if (viaCore) return viaCore.json.value as OefIssue[];
    const out: OefIssue[] = [];
    const add = (part: string, issues: OefIssue[]): void => {
        for (const issue of issues) out.push({ ...issue, part });
    };
    const type = (pkg as { type?: unknown }).type;
    if (type !== 'design' && type !== 'font') {
        out.push({ severity: 'error', path: '', message: `package type must be "design" or "font" (got ${JSON.stringify(type)})` });
        return out;
    }
    const documentPath = OEF_DOCUMENT_PATH[type];
    add('manifest.json', validateManifest(pkg.manifest));
    add('metadata.json', validateMetadata(pkg.metadata));
    add(documentPath, type === 'design' ? validateDesignDocument(pkg.document) : validateFontDocument(pkg.document));

    const c = new Checker();
    const manifest = isObj(pkg.manifest) ? (pkg.manifest as unknown as Json) : {};
    if (manifest.type !== undefined && manifest.type !== type) c.error('/type', `manifest.type is ${JSON.stringify(manifest.type)} but the package is a ${type}`);

    const listed = new Map<string, Json>();
    if (Array.isArray(manifest.parts)) for (const p of manifest.parts) if (isObj(p) && typeof p.path === 'string') listed.set(p.path, p);

    const partIssues = new Checker();
    const reserved = new Set(['mimetype', 'manifest.json', 'metadata.json', OEF_DOCUMENT_PATH.design, OEF_DOCUMENT_PATH.font]);
    const seen = new Set<string>();
    const parts = Array.isArray(pkg.parts) ? pkg.parts : [];
    parts.forEach((part, i) => {
        const p = `/${i}`;
        if (!isObj(part)) return partIssues.error(p, 'a part must be an object');
        const path = part.path;
        if (typeof path !== 'string') return partIssues.error(ptr(p, 'path'), 'a part needs a path');
        const problem = zipNameProblem(path);
        if (problem) partIssues.error(ptr(p, 'path'), `"${path}" is not a valid entry name: it ${problem}`);
        if (reserved.has(path)) partIssues.error(ptr(p, 'path'), `"${path}" is reserved for the package's own entries`);
        if (seen.has(path)) partIssues.error(ptr(p, 'path'), `"${path}" appears twice`);
        seen.add(path);
        if (!(part.data instanceof Uint8Array)) partIssues.error(ptr(p, 'data'), 'part data must be a Uint8Array');
        if (typeof part.mediaType !== 'string' || part.mediaType === '') partIssues.error(ptr(p, 'mediaType'), 'a part needs a media type');
        if (!PART_ROLES.includes(part.role as string)) partIssues.warn(ptr(p, 'role'), `unknown part role ${JSON.stringify(part.role)}`);
        const role = part.role as string;
        if (role === 'document' || role === 'metadata') partIssues.error(ptr(p, 'role'), `role "${role}" is for the package's own parts`);
        if (part.role === 'extension') {
            const ns = part.namespace ?? namespaceFromPath(path);
            if (ns === undefined) partIssues.error(ptr(p, 'namespace'), 'an extension part needs a namespace');
            else if (namespaceFromPath(path) !== ns) partIssues.error(ptr(p, 'path'), `an extension part for "${ns}" must be stored under extensions/${ns}/`);
        }
        if (path === 'thumbnail.png' && part.data instanceof Uint8Array && !PNG_SIGNATURE.every((b, k) => part.data[k] === b)) {
            partIssues.warn(ptr(p, 'data'), 'thumbnail.png is not a PNG');
        }
        const listing = listed.get(path);
        if (!listing) c.error('/parts', `parts does not list "${path}" (writeOefPackage regenerates this list)`);
        else if (listing.role !== part.role || listing.mediaType !== part.mediaType) {
            c.warn('/parts', `the manifest's entry for "${path}" disagrees with the part's role or media type`);
        }
    });
    if (Array.isArray(manifest.parts)) {
        manifest.parts.forEach((p: unknown, i: number) => {
            if (!isObj(p) || typeof p.path !== 'string') return;
            if (p.path !== 'metadata.json' && p.path !== documentPath && !seen.has(p.path)) {
                c.error(`/parts/${i}/path`, `parts lists "${p.path}", which is not in the package`);
            }
        });
    }

    // Packed programs (SPEC.md §5.5), in a package that has not been expanded (readOefPackage expands them).
    const docIssues = new Checker();
    const byPath = new Map<string, Json>();
    for (const part of parts) if (isObj(part) && typeof part.path === 'string' && !byPath.has(part.path)) byPath.set(part.path, part);
    const threads = threadIds(pkg.document);
    forEachStitchProgram(type, pkg.document, (program, pointer) => {
        const ref = get(program, 'packed');
        if (!isObj(ref) || typeof ref.part !== 'string') return;
        const p = ptr(pointer, 'packed');
        const part = byPath.get(ref.part);
        if (!part) return docIssues.error(ptr(p, 'part'), `"${ref.part}" is not a part of the package`);
        if (part.role !== PACKED_STITCHES_ROLE) docIssues.error(ptr(p, 'part'), `"${ref.part}" has role ${JSON.stringify(part.role)}, not "${PACKED_STITCHES_ROLE}"`);
        const data = part.data;
        const { offset, length } = ref;
        if (!(data instanceof Uint8Array) || !Number.isInteger(offset) || !Number.isInteger(length) || (offset as number) < 0 || (length as number) < 0) return;
        const end = (offset as number) + (length as number);
        if (end > data.length) return docIssues.error(p, `bytes ${offset as number} to ${end} are outside "${ref.part}", which has ${data.length} bytes`);
        try {
            decodePackedOps(data, threads, offset as number, end);
        } catch (e) {
            docIssues.error(p, `the packed program is malformed: ${(e as Error).message}`);
        }
    });
    add(documentPath, docIssues.issues);

    const found = safeNamespaces(pkg);
    const declared = Array.isArray(manifest.extensionsUsed) ? (manifest.extensionsUsed as unknown[]) : [];
    for (const ns of found) {
        if (!declared.includes(ns)) c.warn('/extensionsUsed', `namespace "${ns}" is used but not listed in extensionsUsed`);
    }
    declared.forEach((ns, i) => {
        if (typeof ns === 'string' && !found.includes(ns)) c.warn(`/extensionsUsed/${i}`, `"${ns}" is listed but does not appear in the package`);
    });

    add('manifest.json', c.issues);
    for (const issue of partIssues.issues) out.push({ ...issue, part: 'parts' });
    return out;
}

function safeNamespaces(pkg: OefPackage): string[] {
    try {
        const parts = Array.isArray(pkg.parts) ? pkg.parts.filter((p) => isObj(p) && typeof p.path === 'string') : [];
        return collectExtensionsUsed({ document: pkg.document, metadata: pkg.metadata, parts });
    } catch {
        return [];
    }
}
