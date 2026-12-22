/**
 * Documents with stitch programs in every place SPEC.md allows them, some
 * packable and some not (SPEC.md §5.5), for the packed-program tests.
 */

import {
    OEF_MEDIA_TYPE,
    ZipReader,
    createDesignPackage,
    createFontPackage,
    designDigest,
    objectDigest,
    writeZip,
    type OefDesignDocument,
    type OefDesignPackage,
    type OefFontDocument,
    type OefFontPackage,
    type OefStitchOp,
} from '../../src/index.js';
import { FIXED_DATES, TEST_GENERATOR } from './examples.js';

/** A deterministic pseudo-random generator (mulberry32). */
export function rng(seed: number): () => number {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

/** `points` integer points of a zigzag walk. */
export function walk(points: number, seed: number, start: [number, number] = [0, 0]): number[] {
    const r = rng(seed);
    let [x, y] = start;
    const xy: number[] = [];
    for (let i = 0; i < points; i++) {
        x += Math.round((i % 2 ? -1 : 1) * (20 + r() * 10));
        y += Math.round(r() * 4);
        xy.push(x, y);
    }
    return xy;
}

const GEN = { name: 'ThreadReady Engine', version: '0.2.0' };
export const THREADS = [
    { id: 'L1', color: '#112233' },
    { id: 'L2', color: '#AA0000', name: 'Red' },
];

/**
 * A hybrid font: glyph A has a packable object cache and a packable stitch
 * set with extensions; B's stitch set has non-integer coordinates; C's is
 * too short to pack by default; D has a group whose cache is packable.
 */
export function packedTestFont(): OefFontDocument {
    const doc: OefFontDocument = {
        unitsPerMm: 10,
        family: 'Packed Test',
        kind: 'hybrid',
        metrics: { referenceHeight: 400 },
        stitchSizes: [{ id: 's', height: 400 }],
        threads: THREADS.map((t) => ({ ...t })),
        glyphs: [
            {
                id: 'A',
                unicode: [65],
                advance: 300,
                objects: [{ id: 'o1', type: 'run', thread: 'L1', path: 'M 0 0 L 300 0', stitches: { generator: GEN, ops: [] } }],
                stitches: [
                    {
                        size: 's',
                        advance: 300,
                        program: {
                            generator: GEN,
                            ops: [
                                { op: 'color', thread: 'L2' },
                                { op: 'jump', xy: [0, 0, 5, -5] },
                                { op: 'stitch', xy: walk(40, 1) },
                                { op: 'trim' },
                                { op: 'color', thread: 'L1' },
                                { op: 'stitch', xy: walk(30, 2, [100, 50]) },
                            ],
                            extensions: { 'example.x': { note: 'kept' } },
                        },
                    },
                ],
            },
            {
                id: 'B',
                unicode: [66],
                advance: 200,
                stitches: [{ size: 's', advance: 200, program: { ops: [{ op: 'color', thread: 'L1' }, { op: 'stitch', xy: [0.5, ...walk(20, 3), 1] }] } }],
            },
            {
                id: 'C',
                unicode: [67],
                advance: 100,
                stitches: [{ size: 's', advance: 100, program: { ops: [{ op: 'stitch', xy: walk(5, 4) }] } }],
            },
            {
                id: 'D',
                unicode: [68],
                advance: 250,
                objects: [
                    {
                        id: 'g',
                        type: 'group',
                        children: [
                            { id: 'c1', type: 'run', thread: 'L1', path: 'M 0 0 L 100 0' },
                            { id: 'c2', type: 'run', thread: 'L2', path: 'M 0 10 L 100 10' },
                        ],
                        stitches: { ops: [{ op: 'color', thread: 'L1' }, { op: 'stitch', xy: walk(25, 5) }, { op: 'color', thread: 'L2' }, { op: 'stitch', xy: walk(25, 6) }] },
                    },
                ],
            },
        ],
    };
    const a = doc.glyphs[0]!.objects![0]!;
    a.stitches = { generator: GEN, sourceDigest: objectDigest(a), ops: [{ op: 'color', thread: 'L1' }, { op: 'stitch', xy: walk(60, 7) }] };
    const g = doc.glyphs[3]!.objects![0]!;
    g.stitches!.sourceDigest = objectDigest(g);
    return doc;
}

/**
 * A design: a group with a packable cache and a nested `stitches` object;
 * a stitches object with a stop that has a reason (stays inline); one with
 * a sized sequin (stays inline); one with every packable op; a design cache.
 */
export function packedTestDesign(): OefDesignDocument {
    const doc: OefDesignDocument = {
        unitsPerMm: 10,
        threads: THREADS.map((t) => ({ ...t })),
        objects: [
            {
                id: 'g',
                type: 'group',
                children: [
                    { id: 'nested', type: 'stitches', stitches: { ops: [{ op: 'color', thread: 'L2' }, { op: 'stitch', xy: walk(20, 11) }] } },
                    { id: 'r', type: 'run', thread: 'L1', path: 'M 0 0 L 50 50' },
                ],
            },
            {
                id: 'stop-reason',
                type: 'stitches',
                stitches: { ops: [{ op: 'color', thread: 'L1' }, { op: 'stitch', xy: walk(20, 12) }, { op: 'stop', reason: 'applique-placement' }, { op: 'stitch', xy: walk(20, 13) }] },
            },
            {
                id: 'sized-sequin',
                type: 'stitches',
                stitches: { ops: [{ op: 'color', thread: 'L1' }, { op: 'sequin', xy: walk(20, 14), size: 30 }] },
            },
            {
                id: 'every-op',
                type: 'stitches',
                stitches: {
                    ops: [
                        { op: 'color', thread: 'L2' },
                        { op: 'jump', xy: [-2147483648, 2147483647] },
                        { op: 'stitch', xy: [-2147483648, 2147483647, -2147483647, 2147483646, 0, 0] },
                        { op: 'sequin', xy: walk(12, 15) },
                        { op: 'stop' },
                        { op: 'trim' },
                        { op: 'color', thread: 'L1' },
                        { op: 'color', thread: 'L1' },
                        { op: 'stitch', xy: [-1, -1] },
                    ],
                },
            },
        ],
    };
    const g = doc.objects[0]!;
    g.stitches = { sourceDigest: objectDigest(g), ops: [{ op: 'color', thread: 'L2' }, { op: 'stitch', xy: walk(30, 16) }] };
    const all: OefStitchOp[] = [{ op: 'color', thread: 'L1' }, { op: 'stitch', xy: walk(100, 17) }];
    doc.stitches = { generator: GEN, sourceDigest: designDigest(doc), ops: all };
    return doc;
}

export function packedTestFontPackage(): OefFontPackage {
    return createFontPackage(packedTestFont(), { generator: TEST_GENERATOR, ...FIXED_DATES, metadata: { title: 'Packed' } });
}

export function packedTestDesignPackage(): OefDesignPackage {
    return createDesignPackage(packedTestDesign(), { generator: TEST_GENERATOR, ...FIXED_DATES });
}

/** Every entry of an archive, in archive order. */
export function entriesOf(bytes: Uint8Array): Map<string, Uint8Array> {
    const zip = new ZipReader(bytes);
    const out = new Map<string, Uint8Array>();
    for (const e of [...zip.entries].sort((a, b) => a.localHeaderOffset - b.localHeaderOffset)) out.set(e.name, zip.read(e));
    return out;
}

/** An archive with these entries, `mimetype` stored. */
export function archiveOf(entries: Map<string, Uint8Array>): Uint8Array {
    return writeZip([...entries].map(([name, data]) => ({ name, data, compression: name === 'mimetype' ? ('store' as const) : ('deflate' as const) })));
}

export const json = (bytes: Uint8Array): any => JSON.parse(new TextDecoder().decode(bytes)); // eslint-disable-line @typescript-eslint/no-explicit-any
export const jsonBytes = (value: unknown): Uint8Array => new TextEncoder().encode(JSON.stringify(value));

/**
 * A font package whose single stitch glyph's program is packed as `ref`
 * into a part holding `bin`.
 */
export function rawPackedFont(bin: Uint8Array, ref: unknown = { part: 'stitches.bin', offset: 0, length: bin.length }, options: { role?: string; program?: Record<string, unknown> } = {}): Uint8Array {
    const manifest = {
        oef: '0.1',
        type: 'font',
        document: 'font.json',
        generator: { name: 'test' },
        parts: [
            { path: 'metadata.json', mediaType: 'application/json', role: 'metadata' },
            { path: 'font.json', mediaType: 'application/json', role: 'document' },
            { path: 'stitches.bin', mediaType: 'application/octet-stream', role: options.role ?? 'stitches' },
        ],
    };
    const font = {
        unitsPerMm: 10,
        family: 'Raw',
        kind: 'stitch',
        metrics: { referenceHeight: 100 },
        stitchSizes: [{ id: 's', height: 100 }],
        threads: THREADS,
        glyphs: [{ id: 'A', unicode: [65], stitches: [{ size: 's', advance: 10, program: options.program ?? { packed: ref } }] }],
    };
    return archiveOf(
        new Map([
            ['mimetype', new TextEncoder().encode(OEF_MEDIA_TYPE.font)],
            ['manifest.json', jsonBytes(manifest)],
            ['metadata.json', jsonBytes({})],
            ['font.json', jsonBytes(font)],
            ['stitches.bin', bin],
        ]),
    );
}
