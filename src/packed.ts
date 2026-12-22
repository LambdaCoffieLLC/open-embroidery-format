/**
 * Packed stitch programs (SPEC.md §5.5).
 *
 * A packed program keeps its members in the JSON but moves its `ops` into a
 * binary part as a stream of records: a tag byte, then for point ops a count
 * and zigzag-delta LEB128 points, for `color` the thread's index. The
 * in-memory model never holds packed programs: `readOefPackage` expands them
 * and `writeOefPackage` packs them, so everything else in this library only
 * ever sees `ops`.
 */

import { oefCore, oefCoreWants } from './backend.js';
import { coreNumber, coreResult, OefError, type CoreResult } from './errors.js';
import { isPlainJson, isWellFormed } from './jcs.js';
import type { OefPackageType, OefPackedRef, OefStitchOp } from './types.js';
import { decodeText, encodeText } from './utf8.js';

/** Where `writeOefPackage` puts packed programs (SPEC.md §2.3). */
export const PACKED_STITCHES_PATH = 'stitches.bin';
/** The media type of a `stitches` part. */
export const PACKED_STITCHES_MEDIA_TYPE = 'application/octet-stream';
/** The manifest role of a part holding packed programs. */
export const PACKED_STITCHES_ROLE = 'stitches';
/** `writeOefPackage` leaves programs with fewer points than this inline by default. */
export const DEFAULT_PACK_MIN_POINTS = 16;

/** Record tags (SPEC.md §5.5). */
export const PACKED_TAGS = { stitch: 0x01, jump: 0x02, sequin: 0x03, trim: 0x04, stop: 0x05, color: 0x06 } as const;

const POINT_OPS: readonly (undefined | 'stitch' | 'jump' | 'sequin')[] = [undefined, 'stitch', 'jump', 'sequin'];

type Json = Record<string, unknown>;

function isPlainObject(value: unknown): value is Json {
    return value !== null && typeof value === 'object' && !Array.isArray(value) && !ArrayBuffer.isView(value);
}

// ── A native implementation (backend.ts) ─────────────────────────────

let modelCoreSeen = false;

/**
 * @internal Whether a native implementation with this package's model layer
 * (packed programs, shapes, validation) is installed. Asked before a document
 * is prepared for one, so that without one nothing is: it is asked each time
 * until one answers, and trusted from then on (if it has gone since, the call
 * that follows says so and the TypeScript runs). With `op`, also whether the
 * implementation wants that operation now (`OefCore.wants`): a host may leave
 * some of the model layer to the TypeScript, and nothing is prepared for those.
 */
export function modelCore(op?: string): boolean {
    if (op !== undefined && !oefCoreWants(op)) return false;
    if (!modelCoreSeen) modelCoreSeen = oefCore('oef.modelLayer') !== null;
    return modelCoreSeen;
}

/** @internal A JSON value as a native implementation is given it: its `JSON.stringify` text. */
export function jsonBlob(value: unknown): Uint8Array {
    return encodeText(JSON.stringify(value));
}

/**
 * @internal Thread ids as an operation takes them (`null` for a thread with
 * no id), or `null` when the list is not what the types say (the TypeScript
 * then says what it makes of it).
 */
export function coreThreadIds(threads: readonly (string | undefined)[]): (string | null)[] | null {
    if (!Array.isArray(threads)) return null;
    const ids: (string | null)[] = new Array<string | null>(threads.length);
    for (let i = 0; i < threads.length; i++) {
        const id: unknown = threads[i];
        if (id === undefined) ids[i] = null;
        else if (typeof id === 'string' && isWellFormed(id)) ids[i] = id;
        else return null;
    }
    return ids;
}

/**
 * `packedOpsProblem` or `encodePackedOps` by the native implementation;
 * `null` when the TypeScript should run: there is none, or the ops are not
 * plain JSON (a `NaN` coordinate, a typed array), which the TypeScript names.
 */
function corePackedOps(op: string, ops: readonly unknown[], threads: readonly (string | undefined)[]): CoreResult | null {
    if (!modelCore(op) || !Array.isArray(ops)) return null;
    const ids = coreThreadIds(threads);
    if (!ids || !isPlainJson(ops)) return null;
    return coreResult(op, { threads: ids }, [jsonBlob(ops)]);
}

// ── Integers ─────────────────────────────────────────────────────────

const INT32_MIN = -2147483648;
const INT32_MAX = 2147483647;

function isInt32(v: unknown): v is number {
    return typeof v === 'number' && (v | 0) === v;
}

/** ZigZag form of a signed 32-bit integer: 0, -1, 1, -2, … become 0, 1, 2, 3, … */
export function zigzagEncode(v: number): number {
    if (!isInt32(v)) throw new RangeError(`${v} is not a signed 32-bit integer`);
    return ((v << 1) ^ (v >> 31)) >>> 0;
}

/** The signed 32-bit integer whose zigzag form is `u` (an unsigned 32-bit integer). */
export function zigzagDecode(u: number): number {
    return (u >>> 1) ^ -(u & 1);
}

/** A growable byte buffer. */
class ByteWriter {
    buf: Uint8Array;
    pos = 0;

    constructor(capacity = 1 << 16) {
        this.buf = new Uint8Array(capacity);
    }

    ensure(extra: number): void {
        if (this.pos + extra <= this.buf.length) return;
        let size = this.buf.length * 2;
        while (size < this.pos + extra) size *= 2;
        const next = new Uint8Array(size);
        next.set(this.buf.subarray(0, this.pos));
        this.buf = next;
    }

    /** Unsigned LEB128 of `u` (0 ≤ u < 2^32). Room must have been ensured (5 bytes). */
    varint(u: number): void {
        const buf = this.buf;
        while (u >= 0x80) {
            buf[this.pos++] = (u & 0x7f) | 0x80;
            u >>>= 7;
        }
        buf[this.pos++] = u;
    }

    bytes(): Uint8Array {
        return this.buf.slice(0, this.pos);
    }
}

// ── Encoding ─────────────────────────────────────────────────────────

/** Whether `op` has no members other than `op` and `allowed` (members set to `undefined` count as absent). */
function onlyMembers(op: Json, allowed: string | null): string | null {
    for (const key in op) {
        if (key !== 'op' && key !== allowed && op[key] !== undefined) return key;
    }
    return null;
}

/**
 * Append the records for `ops` to `w`. Returns `null` on success; otherwise
 * why the ops cannot be packed, with `w` left as it was.
 */
function encodeInto(w: ByteWriter, ops: readonly unknown[], threadIndex: ReadonlyMap<string, number>): string | null {
    const start = w.pos;
    const fail = (message: string): string => {
        w.pos = start;
        return message;
    };
    let px = 0;
    let py = 0;
    for (let i = 0; i < ops.length; i++) {
        const op = ops[i];
        if (!isPlainObject(op)) return fail(`op ${i} is not an object`);
        const name = op.op;
        switch (name) {
            case 'stitch':
            case 'jump':
            case 'sequin': {
                const extra = onlyMembers(op, 'xy');
                if (extra !== null) {
                    return fail(name === 'sequin' && extra === 'size' ? `op ${i} (sequin) has a size` : `op ${i} (${name}) has a member "${extra}" a packed op cannot carry`);
                }
                const xy = op.xy;
                if (!Array.isArray(xy) || xy.length < 2 || xy.length % 2 !== 0) return fail(`op ${i} (${name}) does not have an even number of xy entries, at least two`);
                w.ensure(6 + xy.length * 5);
                w.buf[w.pos++] = PACKED_TAGS[name];
                w.varint(xy.length >>> 1);
                for (let k = 0; k < xy.length; k += 2) {
                    const x: unknown = xy[k];
                    const y: unknown = xy[k + 1];
                    if (!isInt32(x) || !isInt32(y)) {
                        const bad = isInt32(x) ? y : x;
                        return fail(`op ${i} (${name}) has ${typeof bad === 'number' ? `the coordinate ${bad}, which is not a 32-bit integer` : 'a coordinate that is not a number'}`);
                    }
                    const dx = x - px;
                    const dy = y - py;
                    if (dx < INT32_MIN || dx > INT32_MAX || dy < INT32_MIN || dy > INT32_MAX) {
                        return fail(`op ${i} (${name}) moves further than a 32-bit delta allows`);
                    }
                    w.varint(((dx << 1) ^ (dx >> 31)) >>> 0);
                    w.varint(((dy << 1) ^ (dy >> 31)) >>> 0);
                    px = x;
                    py = y;
                }
                break;
            }
            case 'trim':
            case 'stop': {
                const extra = onlyMembers(op, null);
                if (extra !== null) {
                    return fail(name === 'stop' && (extra === 'reason' || extra === 'message') ? `op ${i} (stop) has a ${extra}` : `op ${i} (${name}) has a member "${extra}" a packed op cannot carry`);
                }
                w.ensure(1);
                w.buf[w.pos++] = PACKED_TAGS[name];
                break;
            }
            case 'color': {
                const extra = onlyMembers(op, 'thread');
                if (extra !== null) return fail(`op ${i} (color) has a member "${extra}" a packed op cannot carry`);
                const thread = op.thread;
                const index = typeof thread === 'string' ? threadIndex.get(thread) : undefined;
                if (index === undefined) return fail(`op ${i} (color) names ${typeof thread === 'string' ? `thread "${thread}", which is not in threads` : 'no thread'}`);
                w.ensure(6);
                w.buf[w.pos++] = PACKED_TAGS.color;
                w.varint(index);
                break;
            }
            default:
                return fail(typeof name === 'string' ? `op ${i} is "${name}", which this version does not define` : `op ${i} has no op name`);
        }
    }
    return null;
}

/** Thread ids by index, first occurrence first. */
function indexThreads(threads: readonly (string | undefined)[]): Map<string, number> {
    const index = new Map<string, number>();
    threads.forEach((id, i) => {
        if (id !== undefined && !index.has(id)) index.set(id, i);
    });
    return index;
}

/**
 * Why `ops` cannot be packed against `threads` (the document's thread ids,
 * or a font's colour layer ids, in order), or `null` when they can (SPEC.md
 * §5.5): every coordinate an integer with 32-bit deltas; no `stop` with a
 * reason or message; no `sequin` with a size; every `color` thread in
 * `threads`; no unknown ops, and no members on an op beyond the ones the
 * records hold.
 */
export function packedOpsProblem(ops: readonly unknown[], threads: readonly (string | undefined)[]): string | null {
    // A native implementation does the work when a host installed one (backend.ts); the TypeScript below is its reference and fallback.
    const viaCore = corePackedOps('oef.packedOpsProblem', ops, threads);
    if (viaCore) return viaCore.json.value as string | null;
    return encodeInto(new ByteWriter(256), ops, indexThreads(threads));
}

/** The §5.5 record stream for `ops`. Throws `OefError` when they cannot be packed (see `packedOpsProblem`). */
export function encodePackedOps(ops: readonly unknown[], threads: readonly (string | undefined)[]): Uint8Array {
    const viaCore = corePackedOps('oef.encodePackedOps', ops, threads);
    if (viaCore) return viaCore.blobs[0]!;
    const w = new ByteWriter(256);
    const problem = encodeInto(w, ops, indexThreads(threads));
    if (problem !== null) throw new OefError(`These ops cannot be packed: ${problem}`);
    return w.bytes();
}

// ── Decoding ─────────────────────────────────────────────────────────

/** Value of the varint `readVarint` last read. */
let varintValue = 0;

function truncated(recordAt: number): OefError {
    return new OefError(`the record at byte ${recordAt} runs past the end of the program (offset + length)`);
}

/** Read an unsigned LEB128 varint of at most 5 bytes and 32 bits at `pos`; returns the position after it. */
function readVarint(bytes: Uint8Array, pos: number, end: number, recordAt: number): number {
    if (pos >= end) throw truncated(recordAt);
    let b = bytes[pos++]!;
    if (b < 0x80) {
        varintValue = b;
        return pos;
    }
    let v = b & 0x7f;
    for (let shift = 7; shift < 28; shift += 7) {
        if (pos >= end) throw truncated(recordAt);
        b = bytes[pos++]!;
        v |= (b & 0x7f) << shift;
        if (b < 0x80) {
            varintValue = v;
            return pos;
        }
    }
    if (pos >= end) throw truncated(recordAt);
    b = bytes[pos++]!;
    if (b > 0x0f) {
        throw new OefError(`the record at byte ${recordAt} has a varint ${b & 0x80 ? 'longer than 5 bytes' : 'that does not fit in 32 bits'} (at byte ${pos - 1})`);
    }
    varintValue = v + b * 0x10000000;
    return pos;
}

/**
 * Decode the §5.5 record stream in `bytes[start, end)` into ops. `threads`
 * are the document's thread ids (a font's colour layer ids) by index.
 * Strict: throws `OefError` on an unknown tag, a point count of 0, a varint
 * longer than 5 bytes or over 32 bits, a thread index out of range, or a
 * record that runs past `end`. Byte positions in messages are indices into
 * `bytes`.
 */
export function decodePackedOps(
    bytes: Uint8Array,
    threads: readonly (string | undefined)[],
    start = 0,
    end = bytes.length,
): OefStitchOp[] {
    const viaCore = coreDecodePackedOps(bytes, threads, start, end);
    if (viaCore) return viaCore;
    if (!(Number.isInteger(start) && Number.isInteger(end) && start >= 0 && start <= end && end <= bytes.length)) {
        throw new OefError(`bytes ${start} to ${end} are outside the ${bytes.length}-byte part`);
    }
    const ops: OefStitchOp[] = [];
    let pos = start;
    let x = 0;
    let y = 0;
    while (pos < end) {
        const recordAt = pos;
        const tag = bytes[pos++]!;
        switch (tag) {
            case PACKED_TAGS.stitch:
            case PACKED_TAGS.jump:
            case PACKED_TAGS.sequin: {
                pos = readVarint(bytes, pos, end, recordAt);
                const n = varintValue;
                if (n === 0) throw new OefError(`the record at byte ${recordAt} has 0 points; a point record needs at least 1`);
                if (n * 2 > end - pos) throw truncated(recordAt);
                const xy: number[] = [];
                for (let k = 0; k < n; k++) {
                    pos = readVarint(bytes, pos, end, recordAt);
                    x += (varintValue >>> 1) ^ -(varintValue & 1);
                    pos = readVarint(bytes, pos, end, recordAt);
                    y += (varintValue >>> 1) ^ -(varintValue & 1);
                    xy.push(x, y);
                }
                ops.push({ op: POINT_OPS[tag]!, xy });
                break;
            }
            case PACKED_TAGS.trim:
                ops.push({ op: 'trim' });
                break;
            case PACKED_TAGS.stop:
                ops.push({ op: 'stop' });
                break;
            case PACKED_TAGS.color: {
                pos = readVarint(bytes, pos, end, recordAt);
                const t = varintValue;
                const id = t < threads.length ? threads[t] : undefined;
                if (id === undefined) {
                    throw new OefError(
                        t < threads.length
                            ? `the color record at byte ${recordAt} names thread ${t}, which has no id`
                            : `the color record at byte ${recordAt} names thread ${t}, but there ${threads.length === 1 ? 'is 1 thread' : `are ${threads.length} threads`}`,
                    );
                }
                ops.push({ op: 'color', thread: id });
                break;
            }
            default:
                throw new OefError(`unknown record tag 0x${tag.toString(16).padStart(2, '0')} at byte ${recordAt}`);
        }
    }
    return ops;
}

/**
 * `decodePackedOps` by the native implementation, which is given the
 * program's own bytes and where they start; `null` when the TypeScript should
 * run: there is none, or the arguments are not what the types say (it then
 * says what is wrong with them).
 */
function coreDecodePackedOps(bytes: Uint8Array, threads: readonly (string | undefined)[], start: number, end: number): OefStitchOp[] | null {
    if (!(bytes instanceof Uint8Array) || !modelCore('oef.decodePackedOps')) return null;
    if (!(Number.isInteger(start) && Number.isInteger(end) && start >= 0 && start <= end && end <= bytes.length)) return null;
    const ids = coreThreadIds(threads);
    if (!ids) return null;
    const viaCore = coreResult('oef.decodePackedOps', { threads: ids, base: start }, [bytes.subarray(start, end)]);
    return viaCore ? (JSON.parse(decodeText(viaCore.blobs[0]!)) as OefStitchOp[]) : null;
}

// ── Where programs live ──────────────────────────────────────────────

/**
 * Called for each stitch program slot; returns a replacement program, or
 * `undefined` to keep it. `pointer` is the JSON Pointer of the program in
 * the document.
 */
export type StitchProgramVisitor = (program: Json, pointer: string) => Json | undefined;

/**
 * The document with each stitch program replaced as `visit` decides,
 * copying only the objects and arrays on the way to a replaced program (the
 * input is not changed). Programs are visited in document order wherever
 * SPEC.md puts them: an object's `stitches` (at any depth, through
 * `children`), a design's `stitches`, a glyph's objects, and the `program`
 * of each of a glyph's stitch sets.
 */
export function mapStitchPrograms<T>(type: OefPackageType, document: T, visit: StitchProgramVisitor): T {
    if (!isPlainObject(document)) return document;
    let out: Json = document;
    const set = (key: string, value: unknown): void => {
        if (out === document) out = { ...document };
        out[key] = value;
    };
    if (type === 'design') {
        const objects = document.objects;
        if (Array.isArray(objects)) {
            const mapped = mapObjects(objects, '/objects', visit);
            if (mapped !== objects) set('objects', mapped);
        }
        if (isPlainObject(document.stitches)) {
            const replaced = visit(document.stitches, '/stitches');
            if (replaced) set('stitches', replaced);
        }
    } else {
        const glyphs = document.glyphs;
        if (Array.isArray(glyphs)) {
            let list: unknown[] = glyphs;
            glyphs.forEach((glyph: unknown, g) => {
                if (!isPlainObject(glyph)) return;
                const mapped = mapGlyph(glyph, `/glyphs/${g}`, visit);
                if (mapped !== glyph) {
                    if (list === glyphs) list = glyphs.slice();
                    list[g] = mapped;
                }
            });
            if (list !== glyphs) set('glyphs', list);
        }
    }
    return out as T;
}

function mapGlyph(glyph: Json, base: string, visit: StitchProgramVisitor): Json {
    let out = glyph;
    if (Array.isArray(glyph.objects)) {
        const mapped = mapObjects(glyph.objects, `${base}/objects`, visit);
        if (mapped !== glyph.objects) out = { ...out, objects: mapped };
    }
    const sets = glyph.stitches;
    if (Array.isArray(sets)) {
        let list: unknown[] = sets;
        sets.forEach((set: unknown, k) => {
            if (!isPlainObject(set) || !isPlainObject(set.program)) return;
            const replaced = visit(set.program, `${base}/stitches/${k}/program`);
            if (!replaced) return;
            if (list === sets) list = sets.slice();
            list[k] = { ...set, program: replaced };
        });
        if (list !== sets) out = { ...out, stitches: list };
    }
    return out;
}

function mapObjects(list: unknown[], base: string, visit: StitchProgramVisitor): unknown[] {
    let out = list;
    for (let i = 0; i < list.length; i++) {
        const object = list[i];
        if (!isPlainObject(object)) continue;
        let next = object;
        if (isPlainObject(object.stitches)) {
            const replaced = visit(object.stitches, `${base}/${i}/stitches`);
            if (replaced) next = { ...next, stitches: replaced };
        }
        if (Array.isArray(object.children)) {
            const children = mapObjects(object.children, `${base}/${i}/children`, visit);
            if (children !== object.children) next = { ...next, children };
        }
        if (next !== object) {
            if (out === list) out = list.slice();
            out[i] = next;
        }
    }
    return out;
}

/** Call `visit` for each stitch program in the document (see `mapStitchPrograms`). */
export function forEachStitchProgram(type: OefPackageType, document: unknown, visit: (program: Json, pointer: string) => void): void {
    mapStitchPrograms(type, document, (program, pointer) => {
        visit(program, pointer);
        return undefined;
    });
}

/** A copy of `program` with member `from` replaced by `to: value`, in the same position. */
export function replaceProgramMember(program: Json, from: string, to: string, value: unknown): Json {
    const out: Json = {};
    for (const key of Object.keys(program)) {
        const [k, v] = key === from ? [to, value] : [key, program[key]];
        // defineProperty: a member named `__proto__` stays an own member.
        Object.defineProperty(out, k, { value: v, enumerable: true, writable: true, configurable: true });
    }
    if (!(from in program)) Object.defineProperty(out, to, { value, enumerable: true, writable: true, configurable: true });
    return out;
}

/** A document's thread ids (a font's colour layer ids) by index; `undefined` where a thread has no string id. */
export function threadIds(document: unknown): (string | undefined)[] {
    const threads = isPlainObject(document) ? document.threads : undefined;
    if (!Array.isArray(threads)) return [];
    return threads.map((t: unknown) => (isPlainObject(t) && typeof t.id === 'string' ? t.id : undefined));
}

// ── Packing a document ───────────────────────────────────────────────

export interface PackDocumentOptions {
    /** Path of the part the programs go in. Default `stitches.bin`. */
    part?: string;
    /** Pack only programs with at least this many points. Default 16. */
    minPoints?: number;
}

export interface PackedDocument<T> {
    /** The document with packed programs in place of their ops. */
    document: T;
    /** The part's bytes: every packed program, in document order. */
    data: Uint8Array;
    /** How many programs were packed. */
    count: number;
}

function countPoints(ops: readonly unknown[]): number {
    let n = 0;
    for (const op of ops) {
        if (isPlainObject(op) && Array.isArray(op.xy)) n += op.xy.length >>> 1;
    }
    return n;
}

/**
 * Pack every program in the document that can be packed and has at least
 * `minPoints` points (SPEC.md §5.5); the others stay inline. `null` when no
 * program was packed. The input is not changed; the output is a function of
 * the input alone.
 */
export function packDocument<T>(type: OefPackageType, document: T, options: PackDocumentOptions = {}): PackedDocument<T> | null {
    const viaCore = corePackDocument(type, document, options);
    if (viaCore !== undefined) return viaCore;
    const part = options.part ?? PACKED_STITCHES_PATH;
    const minPoints = options.minPoints ?? DEFAULT_PACK_MIN_POINTS;
    const index = indexThreads(threadIds(document));
    const w = new ByteWriter();
    let count = 0;
    const packed = mapStitchPrograms(type, document, (program) => {
        const ops = program.ops;
        if (!Array.isArray(ops) || (program.packed !== undefined && program.packed !== null)) return undefined;
        if (countPoints(ops) < minPoints) return undefined;
        const offset = w.pos;
        if (encodeInto(w, ops, index) !== null) return undefined;
        count++;
        const ref: OefPackedRef = { part, offset, length: w.pos - offset };
        return replaceProgramMember(program, 'ops', 'packed', ref);
    });
    return count === 0 ? null : { document: packed, data: w.bytes(), count };
}

/**
 * `packDocument` by the native implementation: it says which programs to
 * pack and gives the part's bytes, and the document is rebuilt here around
 * them, sharing with the input all that did not change, as the TypeScript's
 * is. `undefined` when the TypeScript should run: there is none, or the
 * document is not plain JSON, or the options are not what the types say.
 */
function corePackDocument<T>(type: OefPackageType, document: T, options: PackDocumentOptions): PackedDocument<T> | null | undefined {
    if (options === null || typeof options !== 'object' || !modelCore('oef.packPrograms')) return undefined;
    const part = options.part ?? PACKED_STITCHES_PATH;
    const minPoints: unknown = options.minPoints ?? DEFAULT_PACK_MIN_POINTS;
    if (typeof minPoints !== 'number' || !isPlainJson(document)) return undefined;
    const viaCore = coreResult('oef.packPrograms', { type: type === 'design' ? 'design' : 'font', minPoints: coreNumber(minPoints) }, [jsonBlob(document)]);
    if (!viaCore) return undefined;
    const packed = packedDocumentFromCore(type, document, part, viaCore.json.value as [string, number, number][]);
    return packed === null ? null : { document: packed, data: viaCore.blobs[0]!, count: (viaCore.json.value as unknown[]).length };
}

/**
 * @internal The document with the programs a native implementation packed
 * (`[pointer, offset, length]` each) holding their reference into `part`;
 * `null` when it packed none.
 */
export function packedDocumentFromCore<T>(type: OefPackageType, document: T, part: string, programs: readonly (readonly [string, number, number])[]): T | null {
    if (programs.length === 0) return null;
    const packed = new Map<string, readonly [string, number, number]>();
    for (const program of programs) packed.set(program[0], program);
    return mapStitchPrograms(type, document, (program, pointer) => {
        const at = packed.get(pointer);
        if (!at) return undefined;
        const ref: OefPackedRef = { part, offset: at[1], length: at[2] };
        return replaceProgramMember(program, 'ops', 'packed', ref);
    });
}
