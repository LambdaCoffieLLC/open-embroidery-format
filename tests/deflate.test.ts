import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { constants, deflateRawSync, inflateRawSync } from 'node:zlib';
import { afterAll, describe, expect, it } from 'vitest';

import { huffmanCodeLengths } from '../src/deflate.js';
import { crc32, deflateRaw, encodePackedOps, inflateRaw, setOefCore, type OefStitchOp } from '../src/index.js';
import { exampleFont } from './helpers/examples.js';

/** Byte equality without vitest's slow element-by-element diff of large arrays. */
function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
    return Buffer.compare(Buffer.from(a.buffer, a.byteOffset, a.byteLength), Buffer.from(b.buffer, b.byteOffset, b.byteLength)) === 0;
}

/** A deterministic pseudo-random generator (mulberry32). */
function rng(seed: number): () => number {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

const text = (n: number): Uint8Array => {
    const words = ['stitch', 'jump', 'color', '{"op":"stitch","xy":[', '12', '-340', ',', ']}', 'satin', '\n'];
    let s = '';
    let seed = 7;
    while (s.length < n) {
        seed = (seed * 1103515245 + 12345) >>> 0;
        s += words[seed % words.length];
    }
    return new TextEncoder().encode(s.slice(0, n));
};

/** A satin-like random walk of stitches, as a program. */
function stitchProgram(points: number, seed: number): OefStitchOp[] {
    const r = rng(seed);
    const ops: OefStitchOp[] = [{ op: 'color', thread: 't1' }];
    let x = 0;
    let y = 0;
    let xy: number[] = [];
    for (let i = 0; i < points; i++) {
        if (i % 500 === 499) {
            ops.push({ op: 'stitch', xy }, { op: 'trim' }, { op: 'jump', xy: [x + 300, y] });
            xy = [];
            x += 300;
        }
        const side = i % 2 === 0 ? 1 : -1;
        x += Math.round(side * (30 + r() * 8));
        y += Math.round(2 + r() * 3);
        xy.push(x, y);
    }
    ops.push({ op: 'stitch', xy });
    return ops;
}

const stitchBytes = encodePackedOps(stitchProgram(60_000, 3), ['t1']);
const stitchJson = new TextEncoder().encode(JSON.stringify({ ops: stitchProgram(20_000, 4) }));

const samples: [string, Uint8Array][] = [
    ['empty', new Uint8Array(0)],
    ['one byte', Uint8Array.of(42)],
    ['two bytes', Uint8Array.of(1, 2)],
    ['zeros', new Uint8Array(200_000)],
    ['a long run of one byte, then another', Uint8Array.from([...new Uint8Array(70_000).fill(7), ...new Uint8Array(70_000).fill(9)])],
    ['text', text(150_000)],
    ['random (all literals)', new Uint8Array(randomBytes(70_000))],
    ['text then random then text', Uint8Array.from([...text(40_000), ...randomBytes(40_000), ...text(40_000)])],
    ['packed stitches', stitchBytes],
    ['stitch JSON', stitchJson],
];

describe('crc32', () => {
    it('matches the standard check value', () => {
        expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926);
        expect(crc32(new Uint8Array(0))).toBe(0);
    });

    it('asks a native implementation only from 4 KiB, where it is faster than the TypeScript', () => {
        // One that counts the calls and declines them: the TypeScript answers every time.
        const asked: number[] = [];
        setOefCore((op, _args, blobs) => {
            if (op === 'oef.crc32') asked.push(blobs![0]!.byteLength);
            return null;
        });
        try {
            const data = randomBytes(10000);
            const expected = (s: number, e: number) => {
                let c = 0xffffffff;
                for (let i = s; i < e; i++) {
                    c ^= data[i]!;
                    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
                }
                return (c ^ 0xffffffff) >>> 0;
            };
            for (const n of [0, 1, 16, 1024, 4095]) expect(crc32(data.subarray(0, n))).toBe(expected(0, n));
            expect(crc32(data, 100, 4195)).toBe(expected(100, 4195));
            expect(asked).toEqual([]);
            expect(crc32(data.subarray(0, 4096))).toBe(expected(0, 4096));
            expect(crc32(data, 100, 4196)).toBe(expected(100, 4196));
            expect(crc32(data)).toBe(expected(0, 10000));
            expect(asked).toEqual([4096, 4096, 10000]);
        } finally {
            setOefCore(null);
        }
    });
});

describe('huffmanCodeLengths', () => {
    /** Kraft sum of the lengths, as a multiple of 2^-maxBits. */
    const kraft = (lengths: Uint8Array, maxBits: number): number =>
        [...lengths].reduce((sum, l) => sum + (l > 0 ? 2 ** (maxBits - l) : 0), 0);
    const cost = (freq: number[], lengths: Uint8Array): number => freq.reduce((sum, f, i) => sum + f * lengths[i]!, 0);
    /** Optimal (unlimited) Huffman cost, by the textbook merge. */
    const huffmanCost = (freq: number[]): number => {
        const q = freq.filter((f) => f > 0).sort((a, b) => a - b);
        let total = 0;
        while (q.length > 1) {
            const merged = q.shift()! + q.shift()!;
            total += merged;
            q.splice(q.findIndex((v) => v > merged) === -1 ? q.length : q.findIndex((v) => v > merged), 0, merged);
        }
        return total;
    };

    it('gives optimal complete codes when no length limit applies', () => {
        const r = rng(11);
        for (let trial = 0; trial < 50; trial++) {
            const freq = Array.from({ length: 2 + Math.floor(r() * 286) }, () => (r() < 0.3 ? 0 : Math.floor(r() * 1000)));
            freq[0] = 1;
            freq[1] = 2;
            // A limit no code reaches (the deepest here is about 25 bits).
            const lengths = huffmanCodeLengths(freq, 40);
            freq.forEach((f, i) => expect(lengths[i]! > 0).toBe(f > 0));
            expect(kraft(lengths, 40)).toBe(2 ** 40);
            expect(cost(freq, lengths)).toBe(huffmanCost(freq));
            // With DEFLATE's limit the code stays complete and within 15 bits.
            const limited = huffmanCodeLengths(freq, 15);
            expect(Math.max(...limited)).toBeLessThanOrEqual(15);
            expect(kraft(limited, 15)).toBe(2 ** 15);
            expect(cost(freq, limited)).toBeLessThanOrEqual(huffmanCost(freq) * 1.01);
        }
    });

    it('limits code lengths (Fibonacci frequencies would need 24 bits) and keeps the code complete', () => {
        const fib = [1, 1];
        while (fib.length < 25) fib.push(fib[fib.length - 1]! + fib[fib.length - 2]!);
        for (const maxBits of [15, 7]) {
            const lengths = huffmanCodeLengths(fib, maxBits);
            expect(Math.max(...lengths)).toBe(maxBits);
            expect(Math.min(...lengths)).toBeGreaterThan(0);
            expect(kraft(lengths, maxBits)).toBe(2 ** maxBits);
            // More frequent symbols never get longer codes.
            for (let i = 1; i < fib.length; i++) expect(lengths[i]!).toBeLessThanOrEqual(lengths[i - 1]!);
        }
    });

    it('always codes at least two symbols', () => {
        expect([...huffmanCodeLengths([0, 0, 5, 0], 15)]).toEqual([1, 0, 1, 0]);
        expect([...huffmanCodeLengths([7, 0, 0], 15)]).toEqual([1, 1, 0]);
        expect([...huffmanCodeLengths([0, 0, 0], 15)]).toEqual([1, 1, 0]);
    });
});

describe('deflateRaw', () => {
    it('produces streams zlib and this inflater decode back to the input, at every level', () => {
        for (const [name, data] of samples) {
            for (const level of [0, 1, 4, 6, 9]) {
                const out = deflateRaw(data, { level });
                expect(sameBytes(new Uint8Array(inflateRawSync(out)), data), `${name} level ${level} (zlib)`).toBe(true);
                expect(sameBytes(inflateRaw(out), data), `${name} level ${level} (inflateRaw)`).toBe(true);
            }
        }
    });

    it('survives fuzzing: random sizes, alphabets, runs and repeats', () => {
        const r = rng(2026);
        for (let trial = 0; trial < 150; trial++) {
            const size = Math.floor(r() ** 2 * 60_000);
            const alphabet = [1, 2, 4, 16, 64, 256][Math.floor(r() * 6)]!;
            const data = new Uint8Array(size);
            let i = 0;
            while (i < size) {
                const mode = r();
                if (mode < 0.5 || i < 10) {
                    data[i++] = Math.floor(r() * alphabet);
                } else if (mode < 0.8) {
                    // Copy from up to 40 KiB back: some matches are out of the window.
                    const from = Math.max(0, i - 1 - Math.floor(r() * 40_000));
                    const len = Math.floor(r() * 300);
                    for (let k = 0; k < len && i < size; k++) data[i++] = data[from + k]!;
                } else {
                    const len = Math.floor(r() * 1000);
                    const b = Math.floor(r() * alphabet);
                    for (let k = 0; k < len && i < size; k++) data[i++] = b;
                }
            }
            const level = 1 + Math.floor(r() * 9);
            const out = deflateRaw(data, { level });
            expect(sameBytes(new Uint8Array(inflateRawSync(out)), data), `trial ${trial} (${size} bytes, alphabet ${alphabet}, level ${level})`).toBe(true);
            expect(sameBytes(inflateRaw(out), data), `trial ${trial} inflateRaw`).toBe(true);
        }
    });

    it('is deterministic', () => {
        for (const [, data] of samples) expect(sameBytes(deflateRaw(data), deflateRaw(data))).toBe(true);
    });

    it('picks the smallest block type: stored for random data, fixed for tiny input, dynamic for text', () => {
        const btype = (out: Uint8Array): number => (out[0]! >> 1) & 3;
        expect(btype(deflateRaw(new Uint8Array(randomBytes(5000))))).toBe(0);
        expect(btype(deflateRaw(Uint8Array.of(1, 2, 3)))).toBe(1);
        expect(btype(deflateRaw(text(20_000)))).toBe(2);
        // Random data costs only the stored blocks' headers.
        const random = new Uint8Array(randomBytes(200_000));
        expect(deflateRaw(random).length).toBeLessThanOrEqual(random.length + 5 * Math.ceil(random.length / 16383) + 5);
        expect([...deflateRaw(new Uint8Array(0))]).toEqual([0x03, 0x00]);
    });

    it('compresses as well as zlib at level 9 (within 2%) on stitch data and JSON', () => {
        const font = new TextEncoder().encode(JSON.stringify(exampleFont()));
        for (const [name, data] of [['packed stitches', stitchBytes], ['stitch JSON', stitchJson], ['font JSON', font], ['text', text(150_000)]] as const) {
            const ours = deflateRaw(data).length;
            const zlib = deflateRawSync(data, { level: 9 }).length;
            expect(ours, `${name}: ${ours} bytes vs zlib ${zlib}`).toBeLessThanOrEqual(Math.ceil(zlib * 1.02));
        }
    });

    it('refuses a level outside 0..9', () => {
        expect(() => deflateRaw(Uint8Array.of(1), { level: 10 })).toThrow(/level/);
        expect(() => deflateRaw(Uint8Array.of(1), { level: 1.5 })).toThrow(/level/);
    });
});

describe('deflateRaw output in Python zlib', () => {
    const python = spawnSync('python3', ['--version']).status === 0;
    const dir = mkdtempSync(join(tmpdir(), 'oef-deflate-'));
    afterAll(() => rmSync(dir, { recursive: true, force: true }));

    it.skipIf(!python)('decompresses to the input', () => {
        const r = rng(99);
        const inputs: Uint8Array[] = samples.map(([, data]) => data);
        for (let i = 0; i < 20; i++) {
            const data = new Uint8Array(Math.floor(r() * 30_000));
            for (let k = 0; k < data.length; k++) data[k] = r() < 0.7 && k > 50 ? data[k - 1 - Math.floor(r() * 50)]! : Math.floor(r() * 256);
            inputs.push(data);
        }
        const expected: string[] = [];
        inputs.forEach((data, i) => {
            writeFileSync(join(dir, `${i}.bin`), deflateRaw(data, { level: 1 + (i % 9) }));
            expected.push(createHash('sha256').update(data).digest('hex'));
        });
        const script = [
            'import hashlib, sys, zlib',
            'for i in range(int(sys.argv[2])):',
            '    data = open("%s/%d.bin" % (sys.argv[1], i), "rb").read()',
            '    print(hashlib.sha256(zlib.decompress(data, -15)).hexdigest())',
        ].join('\n');
        const run = spawnSync('python3', ['-I', '-c', script, dir, String(inputs.length)], { encoding: 'utf8' });
        expect(run.stderr).toBe('');
        expect(run.stdout.trim().split('\n')).toEqual(expected);
    });
});

describe('inflateRaw', () => {
    it('inflates zlib output at every level and strategy (stored, fixed and dynamic blocks)', () => {
        for (const [name, data] of samples) {
            for (const level of [0, 1, 6, 9]) {
                for (const strategy of [constants.Z_DEFAULT_STRATEGY, constants.Z_FIXED, constants.Z_HUFFMAN_ONLY]) {
                    const compressed = new Uint8Array(deflateRawSync(data, { level, strategy }));
                    expect(sameBytes(inflateRaw(compressed), data), `${name} level ${level} strategy ${strategy}`).toBe(true);
                }
            }
        }
    });

    it('inflates streams that alternate stored and Huffman blocks', () => {
        // A small memLevel forces many blocks; the random middle makes zlib store some of them.
        const data = samples[7]![1];
        const compressed = new Uint8Array(deflateRawSync(data, { level: 6, memLevel: 1 }));
        expect(sameBytes(inflateRaw(compressed), data)).toBe(true);
    });

    it('bounds the output', () => {
        const compressed = new Uint8Array(deflateRawSync(new Uint8Array(100_000)));
        expect(() => inflateRaw(compressed, 99_999)).toThrow(/exceeds the limit/);
        expect(inflateRaw(compressed, 100_000)).toHaveLength(100_000);
    });

    it('rejects truncated and corrupt streams', () => {
        const compressed = new Uint8Array(deflateRawSync(text(50_000)));
        expect(() => inflateRaw(compressed.subarray(0, compressed.length >> 1))).toThrow(/Inflate/);
        expect(() => inflateRaw(Uint8Array.of(0x07))).toThrow(/block type 3/);
        expect(() => inflateRaw(Uint8Array.of(0x01, 0x05, 0x00, 0x00, 0x00))).toThrow(/stored block length/);
        expect(() => inflateRaw(new Uint8Array(0))).toThrow(/end of data/);
    });
});
