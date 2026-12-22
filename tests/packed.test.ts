import { describe, expect, it } from 'vitest';

import {
    OefError,
    PACKED_TAGS,
    createFontPackage,
    decodePackedOps,
    designDigest,
    encodePackedOps,
    forEachStitchProgram,
    glyphDigest,
    objectDigest,
    packDocument,
    packedOpsProblem,
    readOefPackage,
    validatePackage,
    writeOefPackage,
    zigzagDecode,
    zigzagEncode,
    type OefDesignPackage,
    type OefFontPackage,
    type OefStitchOp,
} from '../src/index.js';
import { FIXED_DATES } from './helpers/examples.js';
import {
    THREADS,
    archiveOf,
    entriesOf,
    json,
    jsonBytes,
    packedTestDesignPackage,
    packedTestFont,
    packedTestFontPackage,
    rawPackedFont,
    rng,
    walk,
} from './helpers/packed-fixtures.js';

const IDS = THREADS.map((t) => t.id);
const bytes = (...b: number[]): Uint8Array => Uint8Array.from(b);
const sameBytes = (a: Uint8Array, b: Uint8Array): boolean => Buffer.compare(Buffer.from(a), Buffer.from(b)) === 0;

/** Pointers of the packed and inline programs in a raw (unexpanded) document. */
function programKinds(type: 'design' | 'font', doc: unknown): { packed: string[]; inline: string[] } {
    const out = { packed: [] as string[], inline: [] as string[] };
    forEachStitchProgram(type, doc, (program, pointer) => (program.packed ? out.packed : out.inline).push(pointer));
    return out;
}

describe('zigzag and varints', () => {
    it('zigzag maps 0, -1, 1, -2, … to 0, 1, 2, 3, … and back at the 32-bit edges', () => {
        const cases: [number, number][] = [
            [0, 0],
            [-1, 1],
            [1, 2],
            [-2, 3],
            [2147483647, 4294967294],
            [-2147483647, 4294967293],
            [-2147483648, 4294967295],
        ];
        for (const [v, u] of cases) {
            expect(zigzagEncode(v), `${v}`).toBe(u);
            expect(zigzagDecode(u), `${u}`).toBe(v);
        }
        expect(() => zigzagEncode(2147483648)).toThrow(RangeError);
        expect(() => zigzagEncode(0.5)).toThrow(RangeError);
    });

    it('writes LEB128 varints of 1 to 5 bytes', () => {
        const point = (dx: number): number[] => [...encodePackedOps([{ op: 'stitch', xy: [dx, 0] }], [])].slice(2, -1);
        expect(point(0)).toEqual([0x00]);
        expect(point(-1)).toEqual([0x01]);
        expect(point(63)).toEqual([0x7e]);
        expect(point(64)).toEqual([0x80, 0x01]);
        expect(point(-120)).toEqual([0xef, 0x01]);
        expect(point(2147483647)).toEqual([0xfe, 0xff, 0xff, 0xff, 0x0f]);
        expect(point(-2147483648)).toEqual([0xff, 0xff, 0xff, 0xff, 0x0f]);
    });

    it('encodes a program to the bytes SPEC.md §5.5 describes', () => {
        const ops: OefStitchOp[] = [
            { op: 'color', thread: 'L2' },
            { op: 'jump', xy: [-120, -40] },
            { op: 'stitch', xy: [-120, -40, -95, -40] },
            { op: 'trim' },
            { op: 'stop' },
            { op: 'sequin', xy: [-95, -39] },
        ];
        const expected = bytes(0x06, 0x01, 0x02, 0x01, 0xef, 0x01, 0x4f, 0x01, 0x02, 0x00, 0x00, 0x32, 0x00, 0x04, 0x05, 0x03, 0x01, 0x00, 0x02);
        expect([...encodePackedOps(ops, IDS)]).toEqual([...expected]);
        expect(decodePackedOps(expected, IDS)).toEqual(ops);
    });

    it('round-trips random programs', () => {
        const r = rng(5);
        for (let trial = 0; trial < 200; trial++) {
            const ops: OefStitchOp[] = [];
            for (let i = 0, n = Math.floor(r() * 30); i < n; i++) {
                const k = Math.floor(r() * 6);
                const big = r() < 0.1;
                const coord = (): number => (big ? Math.floor(r() * 2 ** 31) * (r() < 0.5 ? -1 : 1) : Math.floor(r() * 2000) - 1000);
                const xy = Array.from({ length: 2 * (1 + Math.floor(r() * 20)) }, coord);
                if (k === 0) ops.push({ op: 'color', thread: IDS[Math.floor(r() * 2)]! });
                else if (k === 1) ops.push({ op: 'stitch', xy });
                else if (k === 2) ops.push({ op: 'jump', xy });
                else if (k === 3) ops.push({ op: 'sequin', xy });
                else ops.push({ op: k === 4 ? 'trim' : 'stop' });
            }
            const problem = packedOpsProblem(ops, IDS);
            if (problem !== null) {
                expect(problem).toMatch(/32-bit delta/);
                continue;
            }
            expect(decodePackedOps(encodePackedOps(ops, IDS), IDS)).toEqual(ops);
        }
    });
});

describe('packing eligibility (SPEC.md §5.5)', () => {
    const cases: [string, unknown[], RegExp | null][] = [
        ['integer points and every op', [{ op: 'color', thread: 'L1' }, { op: 'jump', xy: [1, 2] }, { op: 'stitch', xy: [1, 2, 3, 4] }, { op: 'sequin', xy: [5, 6] }, { op: 'trim' }, { op: 'stop' }], null],
        ['no ops at all', [], null],
        ['members set to undefined', [{ op: 'stop', reason: undefined }, { op: 'stitch', xy: [1, 2], extensions: undefined }], null],
        ['a non-integer coordinate', [{ op: 'stitch', xy: [1, 2.5] }], /not a 32-bit integer/],
        ['a coordinate beyond 32 bits', [{ op: 'stitch', xy: [2147483648, 0] }], /not a 32-bit integer/],
        ['a delta beyond 32 bits', [{ op: 'stitch', xy: [-2147483648, 0, 2147483647, 0] }], /32-bit delta/],
        ['a string coordinate', [{ op: 'stitch', xy: ['1', 2] }], /not a number/],
        ['an odd xy', [{ op: 'jump', xy: [1, 2, 3] }], /even number/],
        ['an empty xy', [{ op: 'jump', xy: [] }], /even number/],
        ['a stop with a reason', [{ op: 'stop', reason: 'foam' }], /stop\) has a reason/],
        ['a stop with a message', [{ op: 'stop', message: 'Place foam' }], /stop\) has a message/],
        ['a stop with a null reason', [{ op: 'stop', reason: null }], /stop\) has a reason/],
        ['a sequin with a size', [{ op: 'sequin', xy: [1, 2], size: 30 }], /sequin\) has a size/],
        ['a color not in threads', [{ op: 'color', thread: 'L9' }], /thread "L9", which is not in threads/],
        ['a color with no thread', [{ op: 'color' }], /no thread/],
        ['an unknown op', [{ op: 'loop', xy: [1, 2] }], /"loop", which this version does not define/],
        ['an op with an extra member', [{ op: 'stitch', xy: [1, 2], speed: 3 }], /member "speed"/],
        ['an op that is not an object', [null], /not an object/],
    ];
    for (const [name, ops, problem] of cases) {
        it(`${problem ? 'refuses' : 'accepts'} ${name}`, () => {
            const found = packedOpsProblem(ops, IDS);
            if (problem === null) expect(found).toBeNull();
            else expect(found).toMatch(problem);
            if (problem) expect(() => encodePackedOps(ops, IDS)).toThrow(OefError);
        });
    }
});

describe('writeOefPackage packs programs; readOefPackage expands them', () => {
    it('packs a font: glyph stitch sets, object caches and group caches, leaving the rest inline', () => {
        const pkg = packedTestFontPackage();
        const out = writeOefPackage(pkg);
        const entries = entriesOf(out);
        expect([...entries.keys()]).toEqual(['mimetype', 'manifest.json', 'metadata.json', 'font.json', 'stitches.bin']);
        const manifest = json(entries.get('manifest.json')!);
        expect(manifest.parts).toContainEqual({ path: 'stitches.bin', mediaType: 'application/octet-stream', role: 'stitches' });

        const raw = json(entries.get('font.json')!);
        expect(programKinds('font', raw)).toEqual({
            packed: ['/glyphs/0/objects/0/stitches', '/glyphs/0/stitches/0/program', '/glyphs/3/objects/0/stitches'],
            inline: ['/glyphs/1/stitches/0/program', '/glyphs/2/stitches/0/program'],
        });
        // Every other member stays, in its place; packed takes the place of ops.
        expect(Object.keys(raw.glyphs[0].stitches[0].program)).toEqual(['generator', 'packed', 'extensions']);
        expect(Object.keys(raw.glyphs[0].objects[0].stitches)).toEqual(['generator', 'sourceDigest', 'packed']);

        // The programs follow one another in document order and fill the part.
        const refs: { offset: number; length: number }[] = [];
        forEachStitchProgram('font', raw, (p) => p.packed && refs.push(p.packed as { offset: number; length: number }));
        let next = 0;
        for (const ref of refs) {
            expect(ref.offset).toBe(next);
            next += ref.length;
        }
        expect(next).toBe(entries.get('stitches.bin')!.length);

        const back = readOefPackage(out) as OefFontPackage;
        expect(back.document).toEqual(pkg.document);
        expect(back.manifest).toEqual(pkg.manifest);
        expect(back.parts).toEqual([]);
        expect(validatePackage(back).filter((i) => i.severity === 'error')).toEqual([]);
    });

    it('packs a design: group caches, nested stitches objects, every packable op and the design cache', () => {
        const pkg = packedTestDesignPackage();
        expect(validatePackage(pkg).filter((i) => i.severity === 'error')).toEqual([]);
        const out = writeOefPackage(pkg);
        const raw = json(entriesOf(out).get('design.json')!);
        expect(programKinds('design', raw)).toEqual({
            packed: ['/objects/0/stitches', '/objects/0/children/0/stitches', '/objects/3/stitches', '/stitches'],
            inline: ['/objects/1/stitches', '/objects/2/stitches'],
        });
        const back = readOefPackage(out) as OefDesignPackage;
        expect(back.document).toEqual(pkg.document);
        expect(back.manifest).toEqual(pkg.manifest);
        const issues = validatePackage(back);
        expect(issues.filter((i) => i.severity === 'error')).toEqual([]);
        expect(issues.filter((i) => /stale/.test(i.message))).toEqual([]);
    });

    it('keeps digests: packing changes the bytes, not the expanded programs digests are computed over', () => {
        for (const pkg of [packedTestFontPackage(), packedTestDesignPackage()]) {
            const back = readOefPackage(writeOefPackage(pkg));
            if (pkg.type === 'font' && back.type === 'font') {
                pkg.document.glyphs.forEach((g, i) => {
                    expect(glyphDigest(back.document.glyphs[i]!)).toBe(glyphDigest(g));
                    (g.objects ?? []).forEach((o, k) => expect(objectDigest(back.document.glyphs[i]!.objects![k]!)).toBe(objectDigest(o)));
                });
                expect(back.document.glyphs[0]!.objects![0]!.stitches!.sourceDigest).toBe(objectDigest(pkg.document.glyphs[0]!.objects![0]!));
            } else if (pkg.type === 'design' && back.type === 'design') {
                expect(designDigest(back.document)).toBe(designDigest(pkg.document));
                expect(back.document.stitches!.sourceDigest).toBe(designDigest(pkg.document));
                pkg.document.objects.forEach((o, k) => expect(objectDigest(back.document.objects[k]!)).toBe(objectDigest(o)));
            }
        }
    });

    it('is deterministic, does not change its input, and rewrites a read package to the same bytes', () => {
        for (const pkg of [packedTestFontPackage(), packedTestDesignPackage()]) {
            const before = structuredClone(pkg);
            const a = writeOefPackage(pkg);
            expect(pkg).toEqual(before);
            expect(sameBytes(a, writeOefPackage(pkg))).toBe(true);
            expect(sameBytes(a, writeOefPackage(readOefPackage(a)))).toBe(true);
        }
    });

    it('honours packStitches and packMinPoints', () => {
        const pkg = packedTestFontPackage();
        const off = entriesOf(writeOefPackage(pkg, { packStitches: false }));
        expect(off.has('stitches.bin')).toBe(false);
        expect(json(off.get('manifest.json')!).parts.map((p: { path: string }) => p.path)).toEqual(['metadata.json', 'font.json']);
        expect(programKinds('font', json(off.get('font.json')!)).packed).toEqual([]);

        const all = json(entriesOf(writeOefPackage(pkg, { packMinPoints: 0 })).get('font.json')!);
        expect(programKinds('font', all).inline).toEqual(['/glyphs/1/stitches/0/program']); // only the non-integer one
        const big = json(entriesOf(writeOefPackage(pkg, { packMinPoints: 61 })).get('font.json')!);
        expect(programKinds('font', big).packed).toEqual(['/glyphs/0/stitches/0/program']); // 72 points; the cache has 60
        expect(() => writeOefPackage(pkg, { packMinPoints: -1 })).toThrow(/packMinPoints/);
        expect(readOefPackage(writeOefPackage(pkg, { packMinPoints: 0 })).document).toEqual(pkg.document);
    });

    it('writes no stitches part when nothing can be packed', () => {
        const doc = packedTestFont();
        doc.glyphs = [doc.glyphs[1]!, doc.glyphs[2]!];
        const out = entriesOf(writeOefPackage(createFontPackage(doc, FIXED_DATES)));
        expect(out.has('stitches.bin')).toBe(false);
    });

    it('keeps a stitches part no program uses, and packs into a free name beside it', () => {
        const pkg = packedTestFontPackage();
        const stray = { path: 'stitches.bin', mediaType: 'application/octet-stream', role: 'stitches', data: bytes(1, 2, 3) };
        pkg.parts.push(stray);
        const out = writeOefPackage(pkg);
        const entries = entriesOf(out);
        expect([...entries.keys()]).toEqual(['mimetype', 'manifest.json', 'metadata.json', 'font.json', 'stitches-2.bin', 'stitches.bin']);
        expect(programKinds('font', json(entries.get('font.json')!)).packed).toHaveLength(3);
        const warnings: string[] = [];
        const back = readOefPackage(out, { onWarning: (m) => warnings.push(m) });
        expect(back.parts).toEqual([stray]);
        expect(back.manifest.parts.map((p) => p.path)).toEqual(['metadata.json', 'font.json', 'stitches.bin']);
        expect(warnings).toEqual(['"stitches.bin" has role "stitches" but no program is packed in it; it is kept as it is']);
        expect(back.document).toEqual(pkg.document);
    });

    it('packDocument returns null when nothing is packed, and the part and the new document otherwise', () => {
        expect(packDocument('design', { unitsPerMm: 10, threads: [], objects: [] })).toBeNull();
        const packed = packDocument('font', packedTestFont(), { part: 'p.bin' })!;
        expect(packed.count).toBe(3);
        expect(programKinds('font', packed.document).packed).toHaveLength(3);
        const refs: unknown[] = [];
        forEachStitchProgram('font', packed.document, (p) => p.packed && refs.push((p.packed as { part: string }).part));
        expect(refs).toEqual(['p.bin', 'p.bin', 'p.bin']);
    });
});

describe('readOefPackage refuses malformed packed programs', () => {
    const P = String.raw`font\.json#/glyphs/0/stitches/0/program`;
    const stitch = [0x01, 0x02, 0x00, 0x00, 0x02, 0x02];
    const cases: [string, Uint8Array, unknown, RegExp][] = [
        ['an unknown tag', bytes(...stitch, 0x07), undefined, new RegExp(`${P}: .*unknown record tag 0x07 at byte 6`)],
        ['tag 0', bytes(0x00), undefined, /unknown record tag 0x00 at byte 0/],
        ['a point record with 0 points', bytes(0x02, 0x00), undefined, /has 0 points/],
        ['a varint longer than 5 bytes', bytes(0x01, 0x01, 0x80, 0x80, 0x80, 0x80, 0x80, 0x00, 0x00), undefined, /longer than 5 bytes/],
        ['a varint over 32 bits', bytes(0x01, 0x01, 0xff, 0xff, 0xff, 0xff, 0x1f, 0x00), undefined, /does not fit in 32 bits/],
        ['a thread index out of range', bytes(0x06, 0x02), undefined, /names thread 2, but there are 2 threads/],
        ['a record that runs past the end', bytes(...stitch), { part: 'stitches.bin', offset: 0, length: 5 }, /runs past the end/],
        ['a point count larger than the bytes left', bytes(0x01, 0x7f, 0x00, 0x00), undefined, /runs past the end/],
        ['a range outside the part', bytes(...stitch), { part: 'stitches.bin', offset: 2, length: 5 }, /bytes 2 to 7 are outside "stitches.bin", which has 6 bytes/],
        ['a missing part', bytes(...stitch), { part: 'other.bin', offset: 0, length: 6 }, /packed\.part "other\.bin" is not a part of this package/],
        ['the document as the part', bytes(...stitch), { part: 'font.json', offset: 0, length: 6 }, /packed\.part "font\.json" is not a part/],
        ['a negative offset', bytes(...stitch), { part: 'stitches.bin', offset: -1, length: 6 }, new RegExp(`${P}/packed/offset must be an integer`)],
        ['a fractional length', bytes(...stitch), { part: 'stitches.bin', offset: 0, length: 1.5 }, /packed\/length must be an integer/],
        ['no part', bytes(...stitch), { offset: 0, length: 6 }, /packed\/part must be the path of a part/],
        ['a packed member that is not an object', bytes(...stitch), 'stitches.bin', /packed must be an object/],
    ];
    for (const [name, bin, ref, message] of cases) {
        it(name, () => {
            const archive = ref === undefined ? rawPackedFont(bin) : rawPackedFont(bin, ref);
            expect(() => readOefPackage(archive)).toThrow(OefError);
            expect(() => readOefPackage(archive)).toThrow(message);
        });
    }

    it('a program with both ops and packed', () => {
        const archive = rawPackedFont(bytes(0x04), undefined, { program: { ops: [], packed: { part: 'stitches.bin', offset: 0, length: 1 } } });
        expect(() => readOefPackage(archive)).toThrow(/"ops" or "packed", not both/);
    });

    it('a part whose role is not "stitches" (an error when strict, a warning otherwise)', () => {
        const archive = rawPackedFont(bytes(0x04), undefined, { role: 'asset' });
        expect(() => readOefPackage(archive)).toThrow(/has role "asset"; packed programs must be in a part with role "stitches"/);
        const warnings: string[] = [];
        const pkg = readOefPackage(archive, { strict: false, onWarning: (m) => warnings.push(m) });
        expect(warnings.join('\n')).toMatch(/has role "asset"/);
        expect((pkg as OefFontPackage).document.glyphs[0]!.stitches![0]!.program.ops).toEqual([{ op: 'trim' }]);
        expect(pkg.parts.map((p) => [p.path, p.role])).toEqual([['stitches.bin', 'asset']]); // kept: it is not a stitches part
    });

    it('accepts an empty program, and an unlisted stitches.bin (with a warning)', () => {
        expect((readOefPackage(rawPackedFont(new Uint8Array(0))) as OefFontPackage).document.glyphs[0]!.stitches![0]!.program).toEqual({ ops: [] });
        const entries = entriesOf(rawPackedFont(bytes(0x06, 0x01)));
        const manifest = json(entries.get('manifest.json')!);
        manifest.parts.pop();
        entries.set('manifest.json', jsonBytes(manifest));
        const warnings: string[] = [];
        const pkg = readOefPackage(archiveOf(entries), { onWarning: (m) => warnings.push(m) }) as OefFontPackage;
        expect(pkg.document.glyphs[0]!.stitches![0]!.program.ops).toEqual([{ op: 'color', thread: 'L2' }]);
        expect(pkg.parts).toEqual([]);
        expect(warnings).toEqual(['"stitches.bin" is not listed in manifest.parts']);
    });

    it('reads programs that share a part, inline and packed side by side', () => {
        const a = encodePackedOps([{ op: 'stitch', xy: walk(3, 1) }], IDS);
        const b = encodePackedOps([{ op: 'color', thread: 'L1' }, { op: 'jump', xy: [9, 9] }], IDS);
        const bin = Uint8Array.from([...a, ...b]);
        const entries = entriesOf(rawPackedFont(bin));
        const font = json(entries.get('font.json')!);
        font.glyphs.push(
            { id: 'B', unicode: [66], stitches: [{ size: 's', advance: 1, program: { packed: { part: 'stitches.bin', offset: a.length, length: b.length } } }] },
            { id: 'C', unicode: [67], stitches: [{ size: 's', advance: 1, program: { ops: [{ op: 'trim' }] } }] },
        );
        font.glyphs[0].stitches[0].program.packed.length = a.length;
        entries.set('font.json', jsonBytes(font));
        const pkg = readOefPackage(archiveOf(entries)) as OefFontPackage;
        expect(pkg.document.glyphs.map((g) => g.stitches![0]!.program.ops)).toEqual([
            [{ op: 'stitch', xy: walk(3, 1) }],
            [{ op: 'color', thread: 'L1' }, { op: 'jump', xy: [9, 9] }],
            [{ op: 'trim' }],
        ]);
    });
});

describe('decodePackedOps', () => {
    it('reports byte positions in the part and checks its range', () => {
        expect(() => decodePackedOps(bytes(0x04, 0x04, 0x09), [], 1, 3)).toThrow(/unknown record tag 0x09 at byte 2/);
        expect(() => decodePackedOps(bytes(0x04), [], 0, 2)).toThrow(/outside the 1-byte part/);
        expect(decodePackedOps(bytes(0x09, 0x04, 0x09), [], 1, 2)).toEqual([{ op: 'trim' }]);
        expect(() => decodePackedOps(bytes(0x06, 0x00), [undefined])).toThrow(/thread 0, which has no id/);
        expect(PACKED_TAGS).toEqual({ stitch: 1, jump: 2, sequin: 3, trim: 4, stop: 5, color: 6 });
    });
});
