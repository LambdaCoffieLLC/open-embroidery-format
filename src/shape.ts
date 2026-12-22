/**
 * The shape a reader relies on (SPEC.md §4, §5, §8, §9, §12).
 *
 * OEF files come from untrusted sources. `readOefPackage` checks, after
 * expanding packed programs, that every member a reader computes with has
 * the type the specification gives it, and refuses the package with an
 * `OefError` naming the member (a JSON Pointer) when one does not: a reader
 * then never meets a `null` glyph, a stitch program without `ops`, or a
 * `unitsPerMm` of 0 that turns every stitch into NaN.
 *
 * This is not validation (`validate.ts` checks every rule and reports
 * issues); it is the minimum below which a file cannot be read at all.
 * Optional members that are `null` count as absent. Unknown members, object
 * types and ops pass: readers ignore them (SPEC.md §10.1).
 */

import { coreResult, OefError } from './errors.js';
import { isPlainJson, isWellFormed } from './jcs.js';
import { jsonBlob, modelCore } from './packed.js';
import type { OefPackageType } from './types.js';

type Json = Record<string, unknown>;

function isPlainObject(value: unknown): value is Json {
    return value !== null && typeof value === 'object' && !Array.isArray(value) && !ArrayBuffer.isView(value);
}

const isFiniteNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isPositive = (v: unknown): v is number => isFiniteNumber(v) && v > 0;
const show = (v: unknown): string => (v === undefined ? 'missing' : typeof v === 'number' ? String(v) : JSON.stringify(v) ?? String(v));

/** Ops whose points are in `xy` (SPEC.md §5.1). */
const POSITIONAL_OPS = new Set(['stitch', 'jump', 'sequin']);

/**
 * Why `value` is not a stitch program a reader can sew (SPEC.md §5), or
 * undefined when it is one: an object with `ops`, an array of op objects,
 * each with a string `op`; `stitch`, `jump` and `sequin` with an `xy` of an
 * even number (at least two) of finite numbers; `color` with a string
 * `thread`. A program still `packed` (not expanded by `readOefPackage`)
 * passes when its reference is an object. Ops this version does not define
 * pass whatever their members (readers ignore them, SPEC.md §5.1).
 */
export function stitchProgramProblem(value: unknown): string | undefined {
    // A native implementation does the work when a host installed one (backend.ts); the TypeScript below is its reference and fallback.
    const viaCore = coreShape('oef.stitchProgramProblem', undefined, value);
    if (viaCore) return (viaCore.json.value as string | null) ?? undefined;
    if (!isPlainObject(value)) return `a stitch program must be an object, not ${show(value)}`;
    const ops = value.ops;
    if (ops === undefined || ops === null) {
        if (isPlainObject(value.packed)) return undefined;
        return 'a stitch program needs "ops" (an array of operations)';
    }
    if (!Array.isArray(ops)) return `"ops" must be an array of operations, not ${show(ops)}`;
    for (let i = 0; i < ops.length; i++) {
        const op: unknown = ops[i];
        if (!isPlainObject(op)) return `ops/${i} must be an operation object, not ${show(op)}`;
        if (typeof op.op !== 'string') return `ops/${i} needs a string "op"`;
        if (POSITIONAL_OPS.has(op.op)) {
            const xy = op.xy;
            if (!Array.isArray(xy) || xy.length < 2 || xy.length % 2 !== 0) {
                return `ops/${i} (${op.op}) needs "xy", an even number (at least two) of coordinates`;
            }
            for (let k = 0; k < xy.length; k++) {
                if (!isFiniteNumber(xy[k])) return `ops/${i}/xy/${k} must be a number, not ${show(xy[k])}`;
            }
        } else if (op.op === 'color' && typeof op.thread !== 'string') {
            return `ops/${i} (color) needs a string "thread"`;
        }
    }
    return undefined;
}

/**
 * A shape check by the native implementation, of a value that is plain JSON
 * (or `undefined`); `null` when the TypeScript should run: there is none, or
 * the value is something else (a `NaN`, a typed array), which the TypeScript
 * names in its message.
 */
function coreShape(op: string, args: unknown, value: unknown): ReturnType<typeof coreResult> {
    if (!modelCore(op)) return null;
    if (value === undefined) return coreResult(op, args, []);
    return isPlainJson(value) ? coreResult(op, args, [jsonBlob(value)]) : null;
}

class Shape {
    constructor(private readonly where: string) {}

    fail(pointer: string, message: string): never {
        throw new OefError(`${this.where}#${pointer}: ${message}`);
    }

    positive(o: Json, key: string, pointer: string, why = ''): void {
        if (!isPositive(o[key])) this.fail(`${pointer}/${key}`, `must be a positive number${why}, not ${show(o[key])}`);
    }

    /** An optional member: absent or null, or a finite number at least `min`. */
    optionalNumber(o: Json, key: string, pointer: string, min = -Infinity): void {
        const v = o[key];
        if (v === undefined || v === null) return;
        if (!isFiniteNumber(v) || v < min) this.fail(`${pointer}/${key}`, `must be a number${min === 0 ? ' of 0 or more' : ''}, not ${show(v)}`);
    }

    /** An optional member: absent or null, or an object. Returns it. */
    optionalObject(o: Json, key: string, pointer: string): Json | undefined {
        const v = o[key];
        if (v === undefined || v === null) return undefined;
        if (!isPlainObject(v)) this.fail(`${pointer}/${key}`, `must be an object, not ${show(v)}`);
        return v;
    }

    /** An optional member: absent or null, or an array. Returns it. */
    optionalArray(o: Json, key: string, pointer: string): unknown[] | undefined {
        const v = o[key];
        if (v === undefined || v === null) return undefined;
        if (!Array.isArray(v)) this.fail(`${pointer}/${key}`, `must be an array, not ${show(v)}`);
        return v;
    }

    /** Each element of a list must be an object. */
    objects(list: unknown[], pointer: string, what: string): Json[] {
        for (let i = 0; i < list.length; i++) {
            if (!isPlainObject(list[i])) this.fail(`${pointer}/${i}`, `must be ${what} object, not ${show(list[i])}`);
        }
        return list as Json[];
    }

    program(value: unknown, pointer: string): void {
        const problem = stitchProgramProblem(value);
        if (problem) this.fail(pointer, problem);
    }

    /** An optional program member: absent or null, or a program. */
    optionalProgram(o: Json, key: string, pointer: string): void {
        const v = o[key];
        if (v === undefined || v === null) return;
        this.program(v, `${pointer}/${key}`);
    }

    threads(doc: Json, word: string): void {
        const threads = doc.threads as unknown[];
        for (const [i, t] of this.objects(threads, '/threads', `a ${word}`).entries()) {
            if (typeof t.id !== 'string') this.fail(`/threads/${i}/id`, `a ${word} needs a string "id", not ${show(t.id)}`);
            if (typeof t.color !== 'string') this.fail(`/threads/${i}/color`, `a ${word} needs a string "color", not ${show(t.color)}`);
        }
    }

    /** Objects (SPEC.md §6), and the children of groups, at any depth. */
    objectList(list: unknown[], pointer: string): void {
        const stack: [unknown[], string][] = [[list, pointer]];
        while (stack.length > 0) {
            const [items, base] = stack.pop()!;
            for (const [i, obj] of this.objects(items, base, 'an').entries()) {
                this.optionalProgram(obj, 'stitches', `${base}/${i}`);
                const children = obj.children;
                if (Array.isArray(children)) stack.push([children, `${base}/${i}/children`]);
            }
        }
    }
}

/**
 * Refuse, with an `OefError` naming the member, a document whose shape a
 * reader cannot work with (see the module comment). `where` names the part,
 * e.g. `font.json`. Packed programs may be expanded or not.
 */
export function assertDocumentShape(type: OefPackageType, document: unknown, where: string = type === 'font' ? 'font.json' : 'design.json'): void {
    const viaCore =
        (type === 'design' || type === 'font') && typeof where === 'string' && isWellFormed(where)
            ? coreShape('oef.assertDocumentShape', { type, where }, document)
            : null;
    if (viaCore) return;
    const c = new Shape(where);
    if (!isPlainObject(document)) throw new OefError(`${where}: the document must be a JSON object, not ${show(document)}`);
    const doc = document;
    for (const [key, kind] of REQUIRED[type]) {
        const v = doc[key];
        const ok = kind === 'array' ? Array.isArray(v) : kind === 'object' ? isPlainObject(v) : typeof v === kind;
        if (!ok) c.fail(`/${key}`, v === undefined ? 'is required' : `must be ${kind === 'array' || kind === 'object' ? 'an' : 'a'} ${kind}, not ${show(v)}`);
    }
    // §4.1: every length is value / unitsPerMm.
    c.positive(doc, 'unitsPerMm', '', ' (SPEC.md §4.1)');
    if (type === 'design') designShape(c, doc);
    else fontShape(c, doc);
}

const REQUIRED: Record<OefPackageType, [string, 'number' | 'string' | 'array' | 'object'][]> = {
    design: [['unitsPerMm', 'number'], ['threads', 'array'], ['objects', 'array']],
    font: [['unitsPerMm', 'number'], ['family', 'string'], ['kind', 'string'], ['metrics', 'object'], ['threads', 'array'], ['glyphs', 'array']],
};

function designShape(c: Shape, doc: Json): void {
    c.threads(doc, 'thread');
    c.objectList(doc.objects as unknown[], '/objects');
    c.optionalProgram(doc, 'stitches', '');
    const hoop = c.optionalObject(doc, 'hoop', '');
    if (hoop) {
        c.positive(hoop, 'width', '/hoop');
        c.positive(hoop, 'height', '/hoop');
    }
    const machine = c.optionalObject(doc, 'machine', '');
    if (machine) for (const key of ['maxStitchLength', 'minStitchLength', 'trimJumpLength']) c.optionalNumber(machine, key, '/machine', 0);
    c.optionalObject(doc, 'defaults', '');
}

function fontShape(c: Shape, doc: Json): void {
    // §9.2: text is set at k = S / referenceHeight.
    c.positive(doc.metrics as Json, 'referenceHeight', '/metrics', ' (SPEC.md §9.2)');
    c.threads(doc, 'colour layer');

    const sizes = c.optionalArray(doc, 'stitchSizes', '');
    if (sizes) {
        for (const [i, s] of c.objects(sizes, '/stitchSizes', 'a stitch size').entries()) {
            if (typeof s.id !== 'string') c.fail(`/stitchSizes/${i}/id`, `a stitch size needs a string "id", not ${show(s.id)}`);
            c.positive(s, 'height', `/stitchSizes/${i}`);
            const range = s.scaleRange;
            if (range !== undefined && range !== null) {
                if (!Array.isArray(range) || range.length !== 2 || !isPositive(range[0]) || !isPositive(range[1]) || range[0] > range[1]) {
                    c.fail(`/stitchSizes/${i}/scaleRange`, `must be [min, max], two positive numbers, not ${show(range)}`);
                }
            }
        }
    }
    const spacing = c.optionalObject(doc, 'spacing', '');
    if (spacing) for (const key of ['letter', 'word', 'line']) c.optionalNumber(spacing, key, '/spacing');
    const kerning = c.optionalObject(doc, 'kerning', '');
    if (kerning) {
        const pairs = c.optionalArray(kerning, 'pairs', '/kerning');
        for (let i = 0; i < (pairs?.length ?? 0); i++) {
            const p: unknown = pairs![i];
            if (!Array.isArray(p) || p.length !== 3 || typeof p[0] !== 'string' || typeof p[1] !== 'string' || !isFiniteNumber(p[2])) {
                c.fail(`/kerning/pairs/${i}`, `a kerning pair is [leftGlyphId, rightGlyphId, value], not ${show(p)}`);
            }
        }
    }
    c.optionalObject(doc, 'defaults', '');
    const overrides = c.optionalArray(doc, 'sizeOverrides', '');
    if (overrides) {
        for (const [i, o] of c.objects(overrides, '/sizeOverrides', 'a size override').entries()) {
            if (!isFiniteNumber(o.maxSize)) c.fail(`/sizeOverrides/${i}/maxSize`, `must be a number, not ${show(o.maxSize)}`);
            if (!isPlainObject(o.defaults)) c.fail(`/sizeOverrides/${i}/defaults`, `must be an object, not ${show(o.defaults)}`);
        }
    }

    for (const [g, glyph] of c.objects(doc.glyphs as unknown[], '/glyphs', 'a glyph').entries()) {
        const base = `/glyphs/${g}`;
        c.optionalNumber(glyph, 'advance', base);
        const objects = c.optionalArray(glyph, 'objects', base);
        if (objects) c.objectList(objects, `${base}/objects`);
        const sets = c.optionalArray(glyph, 'stitches', base);
        if (!sets) continue;
        for (const [k, set] of c.objects(sets, `${base}/stitches`, 'a stitch set').entries()) {
            // §9.5: size, advance and program are required.
            if (typeof set.size !== 'string') c.fail(`${base}/stitches/${k}/size`, `a stitch set needs a string "size", not ${show(set.size)}`);
            if (!isFiniteNumber(set.advance)) c.fail(`${base}/stitches/${k}/advance`, `a stitch set needs a number "advance", not ${show(set.advance)}`);
            c.program(set.program, `${base}/stitches/${k}/program`);
        }
    }
}
