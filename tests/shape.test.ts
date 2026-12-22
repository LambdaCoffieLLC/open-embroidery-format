/**
 * The shape a reader relies on (`shape.ts`): `readOefPackage` refuses, with an
 * `OefError` naming the member, what no reader can compute with (a `null`
 * glyph or object, a program without `ops`, `unitsPerMm` that is not a
 * positive number, SPEC.md §4.1), and passes what readers must ignore
 * (unknown ops, object types and members). `manifest.extensionsRequired`
 * must be a list of namespaces (SPEC.md §2.4).
 */
import { describe, expect, it } from 'vitest';
import {
    OefError,
    ZipError,
    assertDocumentShape,
    createDesignPackage,
    readOefPackage,
    requiredExtensions,
    stitchProgramProblem,
    unsupportedRequiredExtensions,
    writeOefPackage,
    writeZip,
} from '../src/index.js';

const enc = (s: string): Uint8Array => new TextEncoder().encode(s);

function raw(type: 'design' | 'font', document: unknown, manifest: Record<string, unknown> = {}): Uint8Array {
    const path = type === 'font' ? 'font.json' : 'design.json';
    return writeZip([
        { name: 'mimetype', data: enc(`application/vnd.oef.${type}+zip`), compression: 'store' },
        {
            name: 'manifest.json',
            data: enc(JSON.stringify({ oef: '0.1', type, document: path, generator: { name: 't' }, parts: [
                { path: 'metadata.json', mediaType: 'application/json', role: 'metadata' },
                { path, mediaType: 'application/json', role: 'document' },
            ], ...manifest })),
        },
        { name: 'metadata.json', data: enc('{}') },
        { name: path, data: enc(JSON.stringify(document)) },
    ]);
}

const design = (over: Record<string, unknown> = {}) => ({
    unitsPerMm: 10,
    threads: [{ id: 't1', color: '#000000' }],
    objects: [{ id: 'o', type: 'stitches', thread: 't1', stitches: { ops: [{ op: 'stitch', xy: [0, 0, 10, 0] }] } }],
    ...over,
});

const font = (over: Record<string, unknown> = {}) => ({
    unitsPerMm: 10,
    family: 'F',
    kind: 'stitch',
    metrics: { referenceHeight: 300 },
    stitchSizes: [{ id: 's', height: 300 }],
    threads: [{ id: 'L1', color: '#000000' }],
    glyphs: [{ id: 'A', unicode: [65], stitches: [{ size: 's', advance: 100, program: { ops: [{ op: 'stitch', xy: [0, 0, 50, -300] }] } }] }],
    ...over,
});

describe('readOefPackage refuses what no reader can compute with', () => {
    const refused: [string, 'design' | 'font', unknown, RegExp][] = [
        ['unitsPerMm 0', 'design', design({ unitsPerMm: 0 }), /design\.json#\/unitsPerMm: must be a positive number \(SPEC\.md §4\.1\), not 0/],
        ['unitsPerMm -10', 'font', font({ unitsPerMm: -10 }), /font\.json#\/unitsPerMm: must be a positive number/],
        ['referenceHeight 0', 'font', font({ metrics: { referenceHeight: 0 } }), /font\.json#\/metrics\/referenceHeight: must be a positive number \(SPEC\.md §9\.2\)/],
        ['no referenceHeight', 'font', font({ metrics: {} }), /#\/metrics\/referenceHeight: must be a positive number .*not missing/],
        ['a null object', 'design', design({ objects: [null] }), /design\.json#\/objects\/0: must be an object, not null/],
        ['a null child', 'design', design({ objects: [{ id: 'g', type: 'group', children: [5] }] }), /#\/objects\/0\/children\/0: must be an object, not 5/],
        ['a null glyph', 'font', font({ glyphs: [null] }), /font\.json#\/glyphs\/0: must be a glyph object, not null/],
        ['a null thread', 'design', design({ threads: [null] }), /#\/threads\/0: must be a thread object/],
        ['a thread with no colour', 'font', font({ threads: [{ id: 'L1' }] }), /#\/threads\/0\/color: a colour layer needs a string "color"/],
        ['program: {}', 'font', font({ glyphs: [{ id: 'A', unicode: [65], stitches: [{ size: 's', advance: 1, program: {} }] }] }), /#\/glyphs\/0\/stitches\/0\/program: a stitch program needs "ops"/],
        ['no program', 'font', font({ glyphs: [{ id: 'A', unicode: [65], stitches: [{ size: 's', advance: 1 }] }] }), /#\/glyphs\/0\/stitches\/0\/program: a stitch program must be an object, not missing/],
        ['a set with no advance', 'font', font({ glyphs: [{ id: 'A', unicode: [65], stitches: [{ size: 's', program: { ops: [] } }] }] }), /#\/glyphs\/0\/stitches\/0\/advance/],
        ['packed: null', 'design', design({ stitches: { packed: null } }), /design\.json#\/stitches: a stitch program needs "ops"/],
        ['ops: 5', 'design', design({ stitches: { ops: 5 } }), /#\/stitches: "ops" must be an array of operations, not 5/],
        ['ops: [null]', 'design', design({ stitches: { ops: [null] } }), /#\/stitches: ops\/0 must be an operation object, not null/],
        ['an op with no name', 'design', design({ stitches: { ops: [{ xy: [0, 0] }] } }), /ops\/0 needs a string "op"/],
        ['xy: null', 'design', design({ stitches: { ops: [{ op: 'jump', xy: null }] } }), /ops\/0 \(jump\) needs "xy"/],
        ['an odd xy', 'design', design({ stitches: { ops: [{ op: 'stitch', xy: [0, 0, 1] }] } }), /ops\/0 \(stitch\) needs "xy"/],
        ['a string coordinate', 'design', design({ stitches: { ops: [{ op: 'stitch', xy: [0, '1'] }] } }), /ops\/0\/xy\/1 must be a number, not "1"/],
        ['color with no thread', 'design', design({ stitches: { ops: [{ op: 'color' }] } }), /ops\/0 \(color\) needs a string "thread"/],
        ['an object cache of 5', 'design', design({ objects: [{ id: 'r', type: 'run', thread: 't1', path: 'M 0 0', stitches: 5 }] }), /#\/objects\/0\/stitches: a stitch program must be an object, not 5/],
        ['stitchSizes: [null]', 'font', font({ stitchSizes: [null] }), /#\/stitchSizes\/0: must be a stitch size object/],
        ['a stitch size of height 0', 'font', font({ stitchSizes: [{ id: 's', height: 0 }] }), /#\/stitchSizes\/0\/height: must be a positive number/],
        ['scaleRange: 5', 'font', font({ stitchSizes: [{ id: 's', height: 300, scaleRange: 5 }] }), /#\/stitchSizes\/0\/scaleRange: must be \[min, max\]/],
        ['kerning pairs: [null]', 'font', font({ kerning: { pairs: [null] } }), /#\/kerning\/pairs\/0: a kerning pair is/],
        ['sizeOverrides: [{}]', 'font', font({ sizeOverrides: [{}] }), /#\/sizeOverrides\/0\/maxSize/],
        ['spacing letter "x"', 'font', font({ spacing: { letter: 'x' } }), /#\/spacing\/letter: must be a number/],
        ['a hoop of width 0', 'design', design({ hoop: { width: 0, height: 100 } }), /#\/hoop\/width: must be a positive number/],
        ['glyph stitches: 5', 'font', font({ glyphs: [{ id: 'A', unicode: [65], stitches: 5 }] }), /#\/glyphs\/0\/stitches: must be an array/],
    ];
    for (const [name, type, doc, message] of refused) {
        it(name, () => {
            let error: unknown;
            try {
                readOefPackage(raw(type, doc));
            } catch (e) {
                error = e;
            }
            expect(error).toBeInstanceOf(OefError);
            expect((error as Error).message).toMatch(message);
        });
    }
});

describe('readOefPackage passes what readers ignore', () => {
    it('unknown ops, object types and members, and null optional members', () => {
        const pkg = readOefPackage(
            raw('design', design({
                hoop: null,
                machine: null,
                defaults: null,
                stitches: null,
                objects: [
                    { id: 'x', type: 'sparkle', glitter: true },
                    { id: 'o', type: 'stitches', thread: 't1', stitches: { ops: [{ op: 'future', anything: [1, 'a'] }, { op: 'trim' }, { op: 'stitch', xy: [0, 0, 1, 1] }] } },
                ],
            })),
        );
        expect(pkg.document.objects).toHaveLength(2);
        expect(readOefPackage(raw('font', font({ kerning: null, spacing: null, stitchSizes: null, sizeOverrides: null, glyphs: [{ id: ' ', unicode: [32], advance: 60 }] }))).type).toBe('font');
    });

    it('a document still packed passes assertDocumentShape (its references are checked when expanded)', () => {
        expect(() => assertDocumentShape('design', design({ stitches: { packed: { part: 'stitches.bin', offset: 0, length: 3 } } }))).not.toThrow();
        expect(stitchProgramProblem({ packed: { part: 'stitches.bin', offset: 0, length: 3 } })).toBeUndefined();
        expect(stitchProgramProblem({ ops: [] })).toBeUndefined();
        expect(stitchProgramProblem(null)).toMatch(/must be an object/);
    });

    it('every package this library writes', () => {
        const pkg = createDesignPackage(design() as never, { created: null });
        expect(() => readOefPackage(writeOefPackage(pkg))).not.toThrow();
        expect(() => readOefPackage(writeOefPackage(pkg, { packMinPoints: 0 }))).not.toThrow();
    });
});

describe('manifest.extensionsRequired (SPEC.md §2.4)', () => {
    it('must be a list of namespaces', () => {
        for (const bad of ['oef.design', [5], { ns: true }]) {
            expect(() => readOefPackage(raw('design', design(), { extensionsRequired: bad }))).toThrow(/manifest\.extensionsRequired must be an array of namespaces/);
        }
        expect(readOefPackage(raw('design', design(), { extensionsRequired: ['example.sparkle'] })).manifest.extensionsRequired).toEqual(['example.sparkle']);
    });

    it('says what a reader would have to understand', () => {
        const manifest = { extensionsRequired: ['example.sparkle', 'oef.design', 'example.sparkle'] };
        expect(requiredExtensions(manifest)).toEqual(['example.sparkle', 'oef.design']);
        expect(requiredExtensions({})).toEqual([]);
        expect(requiredExtensions(undefined)).toEqual([]);
        expect(unsupportedRequiredExtensions(manifest, ['oef.design'])).toEqual(['example.sparkle']);
        expect(unsupportedRequiredExtensions(manifest, ['oef.design', 'example.sparkle'])).toEqual([]);
    });
});

it('a ZIP the reader refuses is an OefError too', () => {
    expect(() => readOefPackage(new Uint8Array([1, 2, 3]))).toThrow(ZipError);
    expect(() => readOefPackage(new Uint8Array([1, 2, 3]))).toThrow(OefError);
});
