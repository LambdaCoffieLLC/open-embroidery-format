import { createHash, randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';

import {
    canonicalJson,
    designDigest,
    digestBytes,
    digestJson,
    glyphDigest,
    isCacheCurrent,
    objectDigest,
    objectDigestForm,
    sha256,
    sha256Hex,
    utf8Decode,
    utf8Encode,
} from '../src/index.js';

const ascii = (s: string): Uint8Array => Uint8Array.from(s, (c) => c.charCodeAt(0));
const bytes = (...b: number[]): Uint8Array => Uint8Array.from(b);

describe('sha256', () => {
    it('matches the FIPS 180-4 / NIST vectors', () => {
        expect(sha256Hex(new Uint8Array(0))).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
        expect(sha256Hex(ascii('abc'))).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
        expect(sha256Hex(ascii('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq'))).toBe(
            '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1',
        );
        expect(sha256Hex(new Uint8Array(1_000_000).fill(0x61))).toBe('cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0');
    });

    it('agrees with node:crypto around the padding boundaries', () => {
        for (const n of [1, 55, 56, 57, 63, 64, 65, 119, 120, 127, 128, 129, 1000, 4097]) {
            const data = randomBytes(n);
            expect(sha256Hex(new Uint8Array(data)), `length ${n}`).toBe(createHash('sha256').update(data).digest('hex'));
        }
    });

    it('returns 32 bytes', () => {
        expect(sha256(ascii('abc'))).toHaveLength(32);
    });
});

describe('canonicalJson (RFC 8785)', () => {
    it('sorts members by UTF-16 code units (RFC 8785 §3.2.3)', () => {
        const input = {
            '€': 'Euro Sign',
            '\r': 'Carriage Return',
            'דּ': 'Hebrew Letter Dalet With Dagesh',
            '1': 'One',
            '😀': 'Emoji: Grinning Face',
            '\u0080': 'Control',
            'ö': 'Latin Small Letter O With Diaeresis',
        };
        // Compare text: Object.keys would move the integer-like key "1" first.
        expect(canonicalJson(input)).toBe(
            '{"\\r":"Carriage Return","1":"One","\u0080":"Control","\u00f6":"Latin Small Letter O With Diaeresis",' +
                '"\u20ac":"Euro Sign","\ud83d\ude00":"Emoji: Grinning Face","\ufb33":"Hebrew Letter Dalet With Dagesh"}',
        );
    });

    it('reproduces the RFC 8785 §3.2.2 example', () => {
        const input = JSON.parse(
            '{"numbers":[333333333.33333329,1E30,4.50,2e-3,0.000000000000000000000000001],' +
                '"string":"\\u20ac$\\u000F\\u000aA\'\\u0042\\u0022\\u005c\\\\\\"\\/","literals":[null,true,false]}',
        );
        expect(canonicalJson(input)).toBe(
            '{"literals":[null,true,false],"numbers":[333333333.3333333,1e+30,4.5,0.002,1e-27],"string":"€$\\u000f\\nA\'B\\"\\\\\\\\\\"/"}',
        );
    });

    it('formats numbers as ECMAScript does (RFC 8785 Appendix B)', () => {
        const fromBits = (hex: string): number => {
            const v = new DataView(new ArrayBuffer(8));
            v.setBigUint64(0, BigInt(`0x${hex}`));
            return v.getFloat64(0);
        };
        const table: [string, string][] = [
            ['0000000000000000', '0'],
            ['8000000000000000', '0'],
            ['0000000000000001', '5e-324'],
            ['8000000000000001', '-5e-324'],
            ['7fefffffffffffff', '1.7976931348623157e+308'],
            ['4340000000000000', '9007199254740992'],
            ['4430000000000000', '295147905179352830000'],
            ['44b52d02c7e14af5', '9.999999999999997e+22'],
            ['44b52d02c7e14af6', '1e+23'],
            ['3eb0c6f7a0b5ed8d', '0.000001'],
            ['3eb0c6f7a0b5ed8c', '9.999999999999997e-7'],
            ['41b3de4355555555', '333333333.3333333'],
        ];
        for (const [bits, text] of table) expect(canonicalJson(fromBits(bits)), bits).toBe(text);
        expect(canonicalJson(1e21)).toBe('1e+21');
        expect(canonicalJson(-0)).toBe('0');
        expect(canonicalJson([1e-7, 100, 0.1 + 0.2])).toBe('[1e-7,100,0.30000000000000004]');
    });

    it('escapes strings minimally', () => {
        expect(canonicalJson('a"b\\c\n\t\u0001\u001f/é😀')).toBe('"a\\"b\\\\c\\n\\t\\u0001\\u001f/é😀"');
    });

    it('rejects non-finite numbers anywhere', () => {
        expect(() => canonicalJson(NaN)).toThrow(/non-finite/);
        expect(() => canonicalJson(Infinity)).toThrow(/non-finite/);
        expect(() => canonicalJson({ a: [1, { b: -Infinity }] })).toThrow(/non-finite number at \$\.a\[1\]\.b/);
    });

    it('drops undefined members, writes undefined array items as null, and refuses binary data', () => {
        expect(canonicalJson({ b: 1, a: undefined, c: [undefined] })).toBe('{"b":1,"c":[null]}');
        expect(() => canonicalJson({ x: new Uint8Array(1) })).toThrow(/binary/);
    });
});

describe('utf8', () => {
    const samples = ['', 'plain ASCII', 'café', '€uro', '日本語', '😀 grinning', '\u{10FFFF}', 'mix é € 😀 \u0000 end'];

    it('round-trips text, including astral characters, as TextEncoder/TextDecoder do', () => {
        for (const s of samples) {
            const encoded = utf8Encode(s);
            expect([...encoded]).toEqual([...new TextEncoder().encode(s)]);
            expect(utf8Decode(encoded)).toBe(s);
        }
        expect([...utf8Encode('😀')]).toEqual([0xf0, 0x9f, 0x98, 0x80]);
        expect(utf8Decode(bytes(0xf0, 0x9f, 0x98, 0x80))).toBe('😀');
    });

    it('round-trips a long random string (chunked decoding)', () => {
        let s = '';
        for (let i = 0; i < 30000; i++) {
            const cp = Math.floor(Math.random() * 0x10ffff);
            s += cp >= 0xd800 && cp <= 0xdfff ? 'x' : String.fromCodePoint(cp);
        }
        expect(utf8Decode(utf8Encode(s))).toBe(s);
    });

    it('encodes a large text outside the JavaScript heap, as TextEncoder does (2026-12-10)', async () => {
        // A font's design part can be millions of characters. As a number[] the bytes took 8 heap
        // bytes each and were copied whole as they grew (34 MB in one allocation for one font): one
        // allocation larger than a Node worker's heap room plus 16 MB aborts the process on Linux.
        const text = '{"xy":[' + Array.from({ length: 600_000 }, (_, i) => `${i * 7 - 3},é€😀\ud800`).join(',') + ']}';
        text.charCodeAt(0); // a joined string is flattened on its first read: here, not while profiling
        const { Session } = await import('node:inspector/promises');
        const session = new Session();
        session.connect();
        let encoded = new Uint8Array(0);
        try {
            await session.post('HeapProfiler.enable');
            await session.post('HeapProfiler.startSampling', { samplingInterval: 4096, includeObjectsCollectedByMajorGC: true, includeObjectsCollectedByMinorGC: true });
            encoded = utf8Encode(text);
            const { profile } = await session.post('HeapProfiler.stopSampling');
            const largest = profile.samples.reduce((m, x) => Math.max(m, x.size), 0);
            expect(largest, 'largest single heap allocation (bytes)').toBeLessThan(4 * 1024 * 1024);
        } finally {
            session.disconnect();
        }
        expect(encoded.length).toBeGreaterThan(10_000_000);
        expect(Buffer.from(encoded).equals(Buffer.from(new TextEncoder().encode(text)))).toBe(true);
    }, 60_000);

    it('encodes lone surrogates as U+FFFD', () => {
        expect([...utf8Encode('a\ud800b')]).toEqual([0x61, 0xef, 0xbf, 0xbd, 0x62]);
        expect([...utf8Encode('\udc00')]).toEqual([0xef, 0xbf, 0xbd]);
    });

    it('rejects malformed input when strict, and replaces it otherwise', () => {
        const bad = [
            bytes(0x80), // stray continuation
            bytes(0xc0, 0x80), // overlong NUL
            bytes(0xe0, 0x80, 0x80), // overlong
            bytes(0xed, 0xa0, 0x80), // surrogate
            bytes(0xf4, 0x90, 0x80, 0x80), // above U+10FFFF
            bytes(0xf5, 0x80, 0x80, 0x80),
            bytes(0xff),
            bytes(0xe2, 0x82), // truncated
            bytes(0x61, 0xc3), // truncated at the end
        ];
        for (const b of bad) {
            expect(() => utf8Decode(b), [...b].join(',')).toThrow(/Malformed UTF-8/);
            expect(utf8Decode(b, false)).toContain('�');
        }
        expect(utf8Decode(bytes(0x61, 0xff, 0x62), false)).toBe('a�b');
    });
});

describe('digests (SPEC.md §4.8)', () => {
    it('hashes the JCS form', () => {
        expect(digestBytes(new Uint8Array(0))).toBe('sha256:e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
        expect(digestJson({ b: 1, a: 2 })).toBe(digestJson({ a: 2, b: 1 }));
        expect(digestJson({ a: 1 })).toBe(`sha256:${sha256Hex(utf8Encode('{"a":1}'))}`);
    });

    it('removes the non-sewing members, recursively through children', () => {
        const group = {
            id: 'g',
            type: 'group',
            name: 'Group',
            hidden: false,
            locked: true,
            stitches: { ops: [] },
            extensions: { 'a.b': 1 },
            children: [{ id: 'c', type: 'run', thread: 't', path: 'M 0 0 L 1 0', name: 'child', stitches: { ops: [] } }],
        };
        // `hidden` stays in the digest form: hiding an object changes what its group or design sews.
        expect(objectDigestForm(group)).toEqual({
            id: 'g',
            type: 'group',
            hidden: false,
            children: [{ id: 'c', type: 'run', thread: 't', path: 'M 0 0 L 1 0' }],
        });
        expect(objectDigest({ ...group, children: [{ ...group.children[0]!, hidden: true }] })).not.toBe(objectDigest(group));
        // An absent member and a null one digest the same (SPEC §1.3, §4.8), at any depth.
        const run = { id: 'r', type: 'run', thread: 't', path: 'M 0 0 L 1 0', params: { stitchLength: 25 } };
        expect(objectDigest({ ...run, transform: null, params: { stitchLength: 25, repeats: null } })).toBe(objectDigest(run));
        const renamed = { ...group, name: 'Renamed', children: [{ ...group.children[0]!, name: 'other' }] };
        expect(objectDigest(renamed)).toBe(objectDigest(group));
        expect(objectDigest({ ...group, transform: [1, 0, 0, 1, 5, 0] })).not.toBe(objectDigest(group));
    });

    it('keeps the program of a stitches object in its digest form', () => {
        const block = {
            id: 's',
            type: 'stitches',
            thread: 't',
            name: 'Block',
            stitches: { ops: [{ op: 'stitch', xy: [0, 0, 10, 0] }] },
        };
        const edited = { ...block, stitches: { ops: [{ op: 'stitch', xy: [0, 0, 12, 0] }] } };
        expect(objectDigest(edited)).not.toBe(objectDigest(block));
        expect(objectDigest({ ...block, name: 'Renamed' })).toBe(objectDigest(block));
        // A cache on any other type is still not part of the digest form.
        const run = { id: 'r', type: 'run', thread: 't', path: 'M 0 0 L 1 0' };
        expect(objectDigest({ ...run, stitches: block.stitches })).toBe(objectDigest(run));
    });

    it('computes glyph and design digests', () => {
        const run = { id: 'r', type: 'run', thread: 't', path: 'M 0 0 L 1 0' };
        expect(glyphDigest({})).toBe(digestJson({ objects: [], stitches: [] }));
        expect(glyphDigest({ objects: [run] as never })).toBe(digestJson({ objects: [run], stitches: [] }));
        // An advance or stitch-set edit changes the glyph digest; a stitch set's extensions do not.
        const set = { size: 's', advance: 10, program: { ops: [{ op: 'stitch' as const, xy: [0, 0, 5, 0] }] } };
        expect(glyphDigest({ advance: 10 })).not.toBe(glyphDigest({ advance: 11 }));
        expect(glyphDigest({ stitches: [set] })).not.toBe(glyphDigest({ stitches: [{ ...set, advance: 12 }] }));
        expect(glyphDigest({ stitches: [{ ...set, extensions: { 'x.y': 1 } }] })).toBe(glyphDigest({ stitches: [set] }));
        expect(designDigest({ objects: [] })).toBe(digestJson({ objects: [] }));
        expect(designDigest({ objects: [], machine: { maxStitchLength: 121 } })).not.toBe(designDigest({ objects: [] }));
        // The design digest covers units and defaults, which every object's stitches depend on.
        expect(designDigest({ objects: [], unitsPerMm: 10 })).not.toBe(designDigest({ objects: [], unitsPerMm: 100 }));
        expect(designDigest({ objects: [], defaults: { run: { stitchLength: 25 } } })).not.toBe(designDigest({ objects: [] }));
    });

    it('tells whether a cache is current', () => {
        const d = digestJson({ x: 1 });
        expect(isCacheCurrent(undefined, d)).toBe(false);
        expect(isCacheCurrent({ sourceDigest: d }, d)).toBe(true);
        expect(isCacheCurrent({ sourceDigest: digestJson({ x: 2 }) }, d)).toBe(false);
        expect(isCacheCurrent({}, d)).toBe(true);
        expect(isCacheCurrent({}, d, false)).toBe(false);
    });
});

describe('review regressions', () => {
    it('does not treat Object.prototype names as path commands', async () => {
        const { isStrictPathData } = await import('../src/path-data.js');
        expect(isStrictPathData('M 0 0 toString L 1 1')).toBe(false);
        expect(isStrictPathData('M 0 0 constructor 1 1')).toBe(false);
        expect(isStrictPathData('M 0 0 L 1 1')).toBe(true);
    });

    it('requires two or more namespace segments, each starting with a letter', async () => {
        const { isValidNamespace } = await import('../src/extensions.js');
        expect(isValidNamespace('oef.import')).toBe(true);
        expect(isValidNamespace('oef.stipple-2')).toBe(true);
        expect(isValidNamespace('bx')).toBe(false);
        expect(isValidNamespace('1x.-y')).toBe(false);
        expect(isValidNamespace('a.1b')).toBe(false);
    });
});
