import { describe, expect, it } from 'vitest';

import {
    applyTransform,
    composeTransforms,
    concatPrograms,
    countOps,
    countPenetrations,
    iterateProgram,
    programBounds,
    splitProgramByColor,
    transformProgram,
    type OefStitchOp,
    type OefStitchProgram,
    type Transform,
} from '../src/index.js';

const unknownOp = { op: 'laser', xy: [999, 999], power: 3 } as unknown as OefStitchOp;

const program = (): OefStitchProgram => ({
    generator: { name: 'gen', version: '1' },
    sourceDigest: `sha256:${'0'.repeat(64)}`,
    ops: [
        { op: 'color', thread: 't1' },
        { op: 'jump', xy: [-100, -50] },
        { op: 'stitch', xy: [-100, -50, -90, -50, -80, -40] },
        { op: 'trim' },
        unknownOp,
        { op: 'color', thread: 't1' },
        { op: 'jump', xy: [200, 300] },
        { op: 'sequin', xy: [10, 20, 30, 40], size: 30 },
        { op: 'stop', reason: 'operator' },
        { op: 'color', thread: 't2' },
        { op: 'stitch', xy: [0, 0, 5, 5] },
    ],
});

describe('programBounds', () => {
    it('covers penetrations, and jumps when asked; ignores unknown ops', () => {
        expect(programBounds(program())).toEqual([-100, -50, 30, 40]);
        expect(programBounds(program(), { includeJumps: true })).toEqual([-100, -50, 200, 300]);
        expect(programBounds({ ops: [{ op: 'trim' }] })).toBeNull();
        expect(programBounds({ ops: [{ op: 'jump', xy: [1, 1] }] })).toBeNull();
    });
});

describe('counting', () => {
    it('counts penetrations (stitch and sequin points)', () => {
        expect(countPenetrations(program())).toBe(3 + 2 + 2);
        expect(countPenetrations({ ops: [] })).toBe(0);
    });

    it('counts ops by name, unknown ones included', () => {
        expect(countOps(program())).toEqual({ color: 3, jump: 2, stitch: 2, trim: 1, laser: 1, sequin: 1, stop: 1 });
    });
});

describe('transforms', () => {
    it('applies and composes SVG-order matrices', () => {
        const scale: Transform = [2, 0, 0, 3, 0, 0];
        const move: Transform = [1, 0, 0, 1, 10, 20];
        const rotate: Transform = [0, 1, -1, 0, 0, 0]; // 90°: +x to +y
        expect(applyTransform(move, 1, 2)).toEqual([11, 22]);
        expect(applyTransform(rotate, 1, 0)).toEqual([0, 1]);
        const m = composeTransforms(move, composeTransforms(rotate, scale));
        const [x1, y1] = applyTransform(scale, 3, 4);
        const [x2, y2] = applyTransform(rotate, x1, y1);
        expect(applyTransform(m, 3, 4)).toEqual(applyTransform(move, x2, y2));
    });

    it('maps every point, keeps other members, drops sourceDigest by default and leaves the input alone', () => {
        const input = program();
        const before = JSON.stringify(input);
        const out = transformProgram(input, [2, 0, 0, 2, 1, -1]);
        expect(JSON.stringify(input)).toBe(before);
        expect(out.generator).toEqual(input.generator);
        expect(out.sourceDigest).toBeUndefined();
        expect(out.ops[2]).toEqual({ op: 'stitch', xy: [-199, -101, -179, -101, -159, -81] });
        expect(out.ops[7]).toEqual({ op: 'sequin', xy: [21, 39, 61, 79], size: 30 });
        expect(out.ops[4]).toEqual(unknownOp);
        expect(out.ops[4]).not.toBe(unknownOp);
        expect(transformProgram(input, [1, 0, 0, 1, 0, 0], { keepSourceDigest: true }).sourceDigest).toBe(input.sourceDigest);
    });
});

describe('splitProgramByColor / concatPrograms', () => {
    it('splits where the thread changes, keeping no-op colour changes in place', () => {
        const blocks = splitProgramByColor(program());
        expect(blocks.map((b) => b.thread)).toEqual(['t1', 't2']);
        expect(blocks[0]!.program.ops).toHaveLength(9);
        expect(blocks[1]!.program.ops[0]).toEqual({ op: 'color', thread: 't2' });
        expect(blocks[0]!.program.generator).toEqual({ name: 'gen', version: '1' });
        expect(blocks[0]!.program.sourceDigest).toBeUndefined();
    });

    it('gives ops before any colour change an undefined thread', () => {
        const blocks = splitProgramByColor({ ops: [{ op: 'stitch', xy: [0, 0] }, { op: 'color', thread: 'a' }, { op: 'stitch', xy: [1, 1] }] });
        expect(blocks.map((b) => b.thread)).toEqual([undefined, 'a']);
        expect(splitProgramByColor({ ops: [] })).toEqual([]);
    });

    it('concatenates back to the original ops', () => {
        const p = program();
        const joined = concatPrograms(splitProgramByColor(p).map((b) => b.program));
        expect(joined.ops).toEqual(p.ops);
        expect(joined.generator).toEqual(p.generator);
    });

    it('keeps a generator only when all inputs share it, or one is given', () => {
        const a: OefStitchProgram = { generator: { name: 'a' }, ops: [{ op: 'trim' }] };
        const b: OefStitchProgram = { generator: { name: 'b' }, ops: [{ op: 'trim' }] };
        expect(concatPrograms([a, b]).generator).toBeUndefined();
        expect(concatPrograms([a, { ...a }]).generator).toEqual({ name: 'a' });
        expect(concatPrograms([a, b], { generator: { name: 'c' } }).generator).toEqual({ name: 'c' });
        expect(concatPrograms([])).toEqual({ ops: [] });
    });
});

describe('iterateProgram', () => {
    it('yields every needle position with its thread, and flags points after a trim', () => {
        const points = [...iterateProgram(program())];
        expect(points.map((p) => p.kind)).toEqual(['jump', 'stitch', 'stitch', 'stitch', 'jump', 'sequin', 'sequin', 'stitch', 'stitch']);
        expect(points.map((p) => p.thread)).toEqual(['t1', 't1', 't1', 't1', 't1', 't1', 't1', 't2', 't2']);
        expect(points[4]).toEqual({ kind: 'jump', x: 200, y: 300, thread: 't1', opIndex: 6, pointIndex: 0, afterTrim: true });
        expect(points[5]!.size).toBe(30);
        expect(points[6]!.afterTrim).toBe(false);
        expect(points[2]).toMatchObject({ x: -90, y: -50, opIndex: 2, pointIndex: 1 });
    });

    it('uses the owner thread before the first colour change', () => {
        const [first] = [...iterateProgram({ ops: [{ op: 'stitch', xy: [1, 2] }] }, { thread: 'owner' })];
        expect(first!.thread).toBe('owner');
    });
});
