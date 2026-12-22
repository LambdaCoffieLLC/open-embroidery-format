/**
 * Helpers over stitch programs (SPEC.md §5). They read programs leniently:
 * an op they do not know is skipped (counted under its own name by
 * `countOps`) and copied unchanged by the functions that return programs.
 *
 * Unlike the rest of this package, these never ask a native implementation
 * (backend.ts), though the Rust port has them all: each is one pass over a
 * program already in memory, and handing the program over and taking the
 * result back would cost more than the pass.
 */

import type { Box, OefStitchOp, OefStitchProgram, OefTool, Transform } from './types.js';

type ProgramLike = Pick<OefStitchProgram, 'ops'>;

/** An op as read from a file: it may be one this library does not know. */
interface LooseOp {
    op?: unknown;
    xy?: unknown;
    thread?: unknown;
    size?: unknown;
}

function pointsOf(op: LooseOp): number[] | null {
    return (op.op === 'stitch' || op.op === 'jump' || op.op === 'sequin') && Array.isArray(op.xy) ? (op.xy as number[]) : null;
}

// ── Transforms ───────────────────────────────────────────────────────

/** `[1, 0, 0, 1, 0, 0]`. */
export const IDENTITY_TRANSFORM: Transform = [1, 0, 0, 1, 0, 0];

/** Map a point through `[a, b, c, d, e, f]` (SPEC.md §4.3). */
export function applyTransform(m: Transform, x: number, y: number): [number, number] {
    return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

/** The transform that applies `inner` first, then `outer` (`outer × inner`). */
export function composeTransforms(outer: Transform, inner: Transform): Transform {
    const [a1, b1, c1, d1, e1, f1] = outer;
    const [a2, b2, c2, d2, e2, f2] = inner;
    return [
        a1 * a2 + c1 * b2,
        b1 * a2 + d1 * b2,
        a1 * c2 + c1 * d2,
        b1 * c2 + d1 * d2,
        a1 * e2 + c1 * f2 + e1,
        b1 * e2 + d1 * f2 + f1,
    ];
}

// ── Reading ──────────────────────────────────────────────────────────

export interface OefNeedlePoint {
    kind: 'stitch' | 'jump' | 'sequin';
    x: number;
    y: number;
    /** The current thread: the last `color` op's, or `options.thread` before any. */
    thread: string | undefined;
    /** Index of the op in `program.ops`. */
    opIndex: number;
    /** Index of the point within the op. */
    pointIndex: number;
    /** A `trim` op came after the previous point. */
    afterTrim: boolean;
    /** Sequin size, for `sequin` points that set one. */
    size?: number;
}

/**
 * Every needle position in sewing order: each penetration (`stitch`,
 * `sequin`) and each move (`jump`), with the thread in effect. `thread` is
 * the owner's thread, for programs that do not start with a `color` op.
 */
export function* iterateProgram(program: ProgramLike, options: { thread?: string } = {}): Generator<OefNeedlePoint> {
    let thread = options.thread;
    let afterTrim = false;
    const ops = program.ops as readonly LooseOp[];
    for (let opIndex = 0; opIndex < ops.length; opIndex++) {
        const op = ops[opIndex]!;
        if (op.op === 'color') {
            if (typeof op.thread === 'string') thread = op.thread;
            continue;
        }
        if (op.op === 'trim') {
            afterTrim = true;
            continue;
        }
        const xy = pointsOf(op);
        if (!xy) continue;
        const kind = op.op as OefNeedlePoint['kind'];
        const size = kind === 'sequin' && typeof op.size === 'number' ? op.size : undefined;
        for (let i = 0; i + 1 < xy.length; i += 2) {
            const point: OefNeedlePoint = { kind, x: xy[i]!, y: xy[i + 1]!, thread, opIndex, pointIndex: i / 2, afterTrim };
            if (size !== undefined) point.size = size;
            yield point;
            afterTrim = false;
        }
    }
}

/**
 * The box around the program's penetrations (`stitch` and `sequin` points),
 * and its `jump` points too when `includeJumps`. `null` when there are none.
 */
export function programBounds(program: ProgramLike, options: { includeJumps?: boolean } = {}): Box | null {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const op of program.ops as readonly LooseOp[]) {
        const xy = pointsOf(op);
        if (!xy || (op.op === 'jump' && !options.includeJumps)) continue;
        for (let i = 0; i + 1 < xy.length; i += 2) {
            const x = xy[i]!;
            const y = xy[i + 1]!;
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
        }
    }
    return minX === Infinity ? null : [minX, minY, maxX, maxY];
}

/** Needle penetrations: the points of every `stitch` and `sequin` op. */
export function countPenetrations(program: ProgramLike): number {
    let n = 0;
    for (const op of program.ops as readonly LooseOp[]) {
        if ((op.op === 'stitch' || op.op === 'sequin') && Array.isArray(op.xy)) n += op.xy.length >> 1;
    }
    return n;
}

/**
 * How many ops of each kind the program has, keyed by `op` (unknown ops
 * under their own name; an op without a string `op` under `""`).
 */
export function countOps(program: ProgramLike): Record<string, number> {
    const counts: Record<string, number> = {};
    for (const op of program.ops as readonly LooseOp[]) {
        const key = typeof op.op === 'string' ? op.op : '';
        counts[key] = (counts[key] ?? 0) + 1;
    }
    return counts;
}

// ── Building ─────────────────────────────────────────────────────────

/**
 * A copy of the program with every `stitch`, `jump` and `sequin` point
 * mapped through `matrix`. Other members are kept, except `sourceDigest`,
 * which is dropped (the result was not generated from the owner as it is)
 * unless `keepSourceDigest`. Unknown ops are copied unchanged. Sequin sizes
 * are physical and are not scaled.
 */
export function transformProgram(
    program: OefStitchProgram,
    matrix: Transform,
    options: { keepSourceDigest?: boolean } = {},
): OefStitchProgram {
    const [a, b, c, d, e, f] = matrix;
    const ops = (program.ops as readonly LooseOp[]).map((op) => {
        const xy = pointsOf(op);
        if (!xy) return { ...op } as OefStitchOp;
        const mapped = new Array<number>(xy.length);
        for (let i = 0; i + 1 < xy.length; i += 2) {
            const x = xy[i]!;
            const y = xy[i + 1]!;
            mapped[i] = a * x + c * y + e;
            mapped[i + 1] = b * x + d * y + f;
        }
        return { ...op, xy: mapped } as OefStitchOp;
    });
    const out: OefStitchProgram = { ...program, ops };
    if (!options.keepSourceDigest) delete out.sourceDigest;
    return out;
}

export interface OefColorBlock {
    /** The block's thread: its leading `color` op's, or `undefined` for ops sewn before any `color` op. */
    thread: string | undefined;
    /** The block's ops, starting with its `color` op (when it has one). */
    program: OefStitchProgram;
}

/**
 * Split a program at every `color` op that changes the thread. A `color` op
 * to the current thread is a no-op and stays in its block. Each block keeps
 * the program's `generator`; `concatPrograms` of the blocks' programs gives
 * the original ops back.
 */
export function splitProgramByColor(program: OefStitchProgram): OefColorBlock[] {
    const blocks: OefColorBlock[] = [];
    let thread: string | undefined;
    let ops: OefStitchOp[] = [];
    const flush = (): void => {
        if (ops.length === 0) return;
        const block: OefStitchProgram = { ops };
        if (program.generator) block.generator = program.generator;
        blocks.push({ thread, program: block });
    };
    for (const op of program.ops) {
        const loose = op as LooseOp;
        if (loose.op === 'color' && typeof loose.thread === 'string' && loose.thread !== thread) {
            flush();
            ops = [];
            thread = loose.thread;
        }
        ops.push(op);
    }
    flush();
    return blocks;
}

/**
 * One program with every input's ops, in order. Nothing is inserted: a
 * program that does not start with a `color` op continues in the thread
 * before it. `generator` is `options.generator`, else the inputs' common
 * generator when they all have the same one.
 */
export function concatPrograms(programs: readonly OefStitchProgram[], options: { generator?: OefTool } = {}): OefStitchProgram {
    const ops: OefStitchOp[] = [];
    for (const p of programs) for (const op of p.ops) ops.push(op);
    const out: OefStitchProgram = { ops };
    let generator = options.generator;
    if (!generator && programs.length > 0) {
        const first = programs[0]!.generator;
        const key = first ? JSON.stringify(first) : undefined;
        if (first && programs.every((p) => p.generator && JSON.stringify(p.generator) === key)) generator = first;
    }
    if (generator) out.generator = generator;
    return out;
}
