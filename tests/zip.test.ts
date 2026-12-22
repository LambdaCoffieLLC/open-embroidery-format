import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { afterAll, describe, expect, it } from 'vitest';

import { ZipError, ZipReader, dosDateTime, readZip, writeZip, zipNameProblem, type ZipWriteEntry } from '../src/index.js';
import { buildRawZip, localRecord } from './helpers/raw-zip.js';

const enc = (s: string): Uint8Array => new TextEncoder().encode(s);
const sha = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex');

const work = mkdtempSync(join(tmpdir(), 'oef-zip-'));
afterAll(() => rmSync(work, { recursive: true, force: true }));

const hasPython = spawnSync('python3', ['-c', 'import zipfile'], { encoding: 'utf8' }).status === 0;
const hasZip = spawnSync('zip', ['-v'], { encoding: 'utf8' }).status === 0;
const hasUnzip = spawnSync('unzip', ['-v'], { encoding: 'utf8' }).status === 0;

function python(script: string, ...args: string[]): string {
    const r = spawnSync('python3', ['-I', '-c', script, ...args], { encoding: 'utf8', cwd: work });
    if (r.status !== 0) throw new Error(`python3 failed: ${r.stderr}`);
    return r.stdout;
}

function manyEntries(): ZipWriteEntry[] {
    const entries: ZipWriteEntry[] = [];
    for (let i = 0; i < 300; i++) {
        const kind = i % 4;
        const data =
            kind === 0 ? new Uint8Array(0)
            : kind === 1 ? enc(`entry ${i} `.repeat(i * 3))
            : kind === 2 ? new Uint8Array(randomBytes(i * 7))
            : new Uint8Array(i * 50).fill(i & 0xff);
        entries.push({ name: `dir${i % 7}/entry-${i}.bin`, data, compression: i % 5 === 0 ? 'store' : 'deflate' });
    }
    entries.push({ name: 'unicode/日本語 é 😀.txt', data: enc('名前') });
    return entries;
}

describe('writeZip / ZipReader', () => {
    it('round-trips many entries, stored and deflated', () => {
        const entries = manyEntries();
        const zip = new ZipReader(writeZip(entries));
        expect(zip.entries.map((e) => e.name)).toEqual(entries.map((e) => e.name));
        for (const e of entries) expect(zip.read(e.name), e.name).toEqual(e.data);
        expect(zip.get('dir0/entry-0.bin')!.method).toBe(0);
        expect(zip.get('dir1/entry-1.bin')!.method).toBe(8);
        expect(readZip(writeZip(entries)).map((e) => e.name)).toEqual(entries.map((e) => e.name));
    });

    it('is deterministic', () => {
        const entries = manyEntries();
        expect(writeZip(entries)).toEqual(writeZip(entries));
        expect(writeZip(entries, { modified: '2026-11-04T18:30:00Z' })).toEqual(writeZip(entries, { modified: '2026-11-04T18:30:00Z' }));
    });

    it('stores an entry that deflate would enlarge, unless told not to', () => {
        const data = new Uint8Array(randomBytes(5000));
        expect(new ZipReader(writeZip([{ name: 'r', data }])).get('r')!.method).toBe(0);
        const forced = new ZipReader(writeZip([{ name: 'r', data }], { storeIfLarger: false }));
        expect(forced.get('r')!.method).toBe(8);
        expect(forced.read('r')).toEqual(data);
    });

    it('writes the restricted layout: UTF-8 flag, no extra fields, no data descriptors', () => {
        const bytes = writeZip([{ name: 'mimetype', data: enc('application/vnd.oef.design+zip'), compression: 'store' }, { name: 'a.json', data: enc('{}') }]);
        const v = new DataView(bytes.buffer);
        expect(v.getUint32(0, true)).toBe(0x04034b50);
        expect(v.getUint16(6, true)).toBe(0x0800);
        expect(v.getUint16(8, true)).toBe(0);
        expect(v.getUint16(26, true)).toBe(8);
        expect(v.getUint16(28, true)).toBe(0);
        expect(new TextDecoder().decode(bytes.subarray(30, 38))).toBe('mimetype');
        expect(new TextDecoder().decode(bytes.subarray(38, 68))).toBe('application/vnd.oef.design+zip');
        for (const e of new ZipReader(bytes).entries) {
            expect(e.flags).toBe(0x0800);
            expect(e.localExtraLength).toBe(0);
        }
    });

    it('writes DOS timestamps from the modification date, defaulting to the DOS epoch', () => {
        expect(dosDateTime()).toEqual({ date: 0x21, time: 0 });
        expect(dosDateTime('1970-01-01T00:00:00Z')).toEqual({ date: 0x21, time: 0 });
        const t = dosDateTime('2026-11-04T18:30:41Z');
        expect(t.date).toBe(((2026 - 1980) << 9) | (11 << 5) | 4);
        expect(t.time).toBe((18 << 11) | (30 << 5) | 20);
        const bytes = writeZip([{ name: 'a', data: enc('x') }], { modified: '2026-11-04T18:30:41Z' });
        const v = new DataView(bytes.buffer);
        expect(v.getUint16(10, true)).toBe(t.time);
        expect(v.getUint16(12, true)).toBe(t.date);
        expect(() => dosDateTime('not a date')).toThrow(ZipError);
    });

    it('refuses unsafe and duplicate names when writing', () => {
        for (const name of ['', '/abs', '../evil', 'a/../b', './a', 'a/./b', 'a\\b', 'nul\u0000']) {
            expect(() => writeZip([{ name, data: new Uint8Array(0) }]), JSON.stringify(name)).toThrow(ZipError);
        }
        expect(() => writeZip([{ name: 'a', data: enc('1') }, { name: 'a', data: enc('2') }])).toThrow(/Duplicate/);
        expect(zipNameProblem('assets/images/x.png')).toBeNull();
        expect(zipNameProblem('previews/')).toBeNull();
        expect(zipNameProblem('a..b/c.d')).toBeNull();
    });
});

describe('ZipReader rejects hostile or non-conforming archives', () => {
    const good = (): Uint8Array => writeZip([{ name: 'a.txt', data: enc('hello hello hello hello'), compression: 'store' }]);

    it('rejects input that is not a ZIP', () => {
        expect(() => new ZipReader(new Uint8Array(10))).toThrow(/too short/);
        expect(() => new ZipReader(new Uint8Array(randomBytes(1000)))).toThrow(/end of central directory/);
    });

    it('rejects encrypted entries', () => {
        const zip = buildRawZip([{ name: 'a', data: enc('secret'), flags: 0x0801 }]);
        expect(() => new ZipReader(zip)).toThrow(/encrypted/);
        expect(() => new ZipReader(buildRawZip([{ name: 'a', data: enc('x'), flags: 0x0840 }]))).toThrow(/encrypted/);
    });

    it('rejects unsafe names', () => {
        for (const name of ['../evil', '/etc/passwd', 'a/../../b', 'a\\b', './x', 'x/.', 'a\u0000b']) {
            expect(() => new ZipReader(buildRawZip([{ name, data: enc('x') }])), JSON.stringify(name)).toThrow(/unsafe name/);
        }
    });

    it('rejects duplicate names', () => {
        const zip = buildRawZip([
            { name: 'a', data: enc('1') },
            { name: 'a', data: enc('2') },
        ]);
        expect(() => new ZipReader(zip)).toThrow(/Duplicate entry name "a"/);
    });

    it('rejects a zip bomb by its compression ratio', () => {
        const zeros = new Uint8Array(16 * 1024 * 1024);
        const data = new Uint8Array(deflateRawSync(zeros, { level: 9 }));
        expect(zeros.length / data.length).toBeGreaterThan(1000);
        const zip = buildRawZip([{ name: 'bomb', data, method: 8, uncompressed: zeros }]);
        expect(() => new ZipReader(zip)).toThrow(/compression ratio/);
        // A declared size alone triggers the guard, before anything is inflated.
        const liar = buildRawZip([{ name: 'liar', data: new Uint8Array(100), method: 8, size: 10 * 1024 * 1024, crc: 0 }]);
        expect(() => new ZipReader(liar)).toThrow(/compression ratio/);
        // With the guard relaxed, the real bomb reads (it is only 16 MiB).
        expect(new ZipReader(zip, { maxCompressionRatio: 2000 }).read('bomb')).toHaveLength(zeros.length);
    });

    it('enforces size and count limits', () => {
        const zip = writeZip([{ name: 'a', data: new Uint8Array(1000) }, { name: 'b', data: new Uint8Array(1000) }]);
        expect(() => new ZipReader(zip, { maxEntrySize: 999 })).toThrow(/more than the limit of 999/);
        expect(() => new ZipReader(zip, { maxTotalSize: 1500 })).toThrow(/more than 1500 bytes/);
        expect(() => new ZipReader(zip, { maxEntries: 1 })).toThrow(/2 entries/);
        expect(new ZipReader(zip, { maxEntrySize: 1000, maxTotalSize: 2000, maxEntries: 2 }).entries).toHaveLength(2);
    });

    it('rejects an entry that inflates to more than its declared size', () => {
        const raw = new Uint8Array(5000).fill(7);
        const zip = buildRawZip([{ name: 'a', data: new Uint8Array(deflateRawSync(raw)), method: 8, uncompressed: raw, size: 4000 }]);
        expect(() => new ZipReader(zip).read('a')).toThrow(/could not be decompressed/);
    });

    it('verifies CRC-32', () => {
        const zip = good();
        const pos = 30 + 'a.txt'.length + 2;
        zip[pos] = zip[pos]! ^ 0xff;
        expect(() => new ZipReader(zip).read('a.txt')).toThrow(/CRC-32/);
    });

    it('rejects truncated archives', () => {
        const zip = writeZip([{ name: 'a.json', data: enc('{"a":1}'.repeat(1000)) }, { name: 'b', data: enc('b') }]);
        for (const cut of [1, 10, 22, 100, zip.length >> 1]) {
            expect(() => {
                const r = new ZipReader(zip.subarray(0, zip.length - cut));
                for (const e of r.entries) r.read(e);
            }, `cut ${cut}`).toThrow(ZipError);
        }
    });

    it('rejects ZIP64 and multi-disk archives', () => {
        const zip64Extra = Uint8Array.of(0x01, 0x00, 0x00, 0x00);
        expect(() => new ZipReader(buildRawZip([{ name: 'a', data: enc('x'), centralExtra: zip64Extra }]))).toThrow(/ZIP64/);
        expect(() => new ZipReader(buildRawZip([{ name: 'a', data: enc('x') }], { zip64Locator: true }))).toThrow(/ZIP64/);
        expect(() => new ZipReader(buildRawZip([{ name: 'a', data: enc('x') }], { totalEntries: 0xffff }))).toThrow(/ZIP64/);
        expect(() => new ZipReader(buildRawZip([{ name: 'a', data: enc('x') }], { diskNumber: 1 }))).toThrow(/Multi-disk/);
    });

    it('rejects methods other than stored and deflate', () => {
        expect(() => new ZipReader(buildRawZip([{ name: 'a', data: enc('x'), method: 12 }]))).toThrow(/method 12/);
    });

    it('rejects overlapping entries and local/central disagreement', () => {
        // Entry "outer" stores a complete local record for "inner"; the central directory lists both.
        const innerData = enc('inner data');
        const inner = localRecord('inner', innerData);
        const zip = buildRawZip([
            { name: 'outer', data: inner },
            { name: 'inner', data: innerData, centralOnly: true, centralOffset: 30 + 'outer'.length },
        ]);
        expect(() => new ZipReader(zip)).toThrow(/overlap/);
        expect(() => new ZipReader(buildRawZip([{ name: 'a', localName: 'b', data: enc('x') }]))).toThrow(/disagree on the name/);
    });

    it('accepts a trailing archive comment and directory entries', () => {
        const zip = buildRawZip([{ name: 'dir/', data: new Uint8Array(0) }, { name: 'dir/a', data: enc('x') }], { comment: enc('comment') });
        const r = new ZipReader(zip);
        expect(r.get('dir/')!.isDirectory).toBe(true);
        expect(readZip(zip)).toEqual([{ name: 'dir/a', data: enc('x') }]);
    });
});

describe('interoperability', () => {
    it.skipIf(!hasPython)('reads archives written by Python zipfile', () => {
        const out = join(work, 'python.zip');
        const script = `
import zipfile, hashlib, json, os, random, sys
random.seed(1)
text = ''.join(random.choice(['stitch ', 'jump ', '{"op":"color"} ', '12,-34 ']) for _ in range(40000)).encode()
noise = bytes(random.getrandbits(8) for _ in range(60000))
files = {
    'mimetype': b'application/vnd.oef.design+zip',
    'text.json': text,
    'noise.bin': noise,
    'mixed.bin': text[:20000] + noise[:30000] + text[:20000],
    'empty.txt': b'',
    'unicode/名前 é 😀.txt': 'привет'.encode(),
}
with zipfile.ZipFile(sys.argv[1], 'w') as z:
    for i, (name, data) in enumerate(files.items()):
        method = zipfile.ZIP_STORED if name in ('mimetype', 'noise.bin') else zipfile.ZIP_DEFLATED
        z.writestr(zipfile.ZipInfo(name, (2024, 5, 6, 7, 8, 10)), data, compress_type=method, compresslevel=[1, 6, 9][i % 3])
print(json.dumps({n: hashlib.sha256(d).hexdigest() for n, d in files.items()}))
`;
        const expected = JSON.parse(python(script, out)) as Record<string, string>;
        const zip = new ZipReader(new Uint8Array(readFileSync(out)));
        const got: Record<string, string> = {};
        for (const e of zip.entries) got[e.name] = sha(zip.read(e));
        expect(got).toEqual(expected);
    });

    it.skipIf(!hasZip)('reads archives written by the system zip, including streamed ones with data descriptors', () => {
        writeFileSync(join(work, 'a.txt'), 'alpha '.repeat(5000));
        writeFileSync(join(work, 'b.bin'), randomBytes(3000));
        const plain = spawnSync('zip', ['-q', '-X', join(work, 'plain.zip'), 'a.txt', 'b.bin'], { cwd: work });
        expect(plain.status).toBe(0);
        const streamed = spawnSync('zip', ['-q', '-X', '-', 'a.txt', 'b.bin'], { cwd: work, maxBuffer: 1 << 24 });
        expect(streamed.status).toBe(0);
        for (const bytes of [new Uint8Array(readFileSync(join(work, 'plain.zip'))), new Uint8Array(streamed.stdout)]) {
            const zip = new ZipReader(bytes);
            expect(sha(zip.read('a.txt'))).toBe(sha(new Uint8Array(readFileSync(join(work, 'a.txt')))));
            expect(sha(zip.read('b.bin'))).toBe(sha(new Uint8Array(readFileSync(join(work, 'b.bin')))));
        }
        expect(new ZipReader(new Uint8Array(streamed.stdout)).get('a.txt')!.flags & 0x0008).toBe(0x0008);
    });

    it.skipIf(!hasPython)('writes archives that python -m zipfile -t accepts and Python extracts exactly', () => {
        const entries = manyEntries();
        const out = join(work, 'ours.zip');
        writeFileSync(out, writeZip(entries, { modified: '2026-11-04T18:30:00Z' }));
        const test = spawnSync('python3', ['-I', '-m', 'zipfile', '-t', out], { encoding: 'utf8' });
        expect(test.status, test.stderr).toBe(0);
        const listing = JSON.parse(
            python(
                `
import zipfile, hashlib, json, sys
with zipfile.ZipFile(sys.argv[1]) as z:
    print(json.dumps([[i.filename, hashlib.sha256(z.read(i)).hexdigest(), i.date_time[:5], i.flag_bits & 0x800] for i in z.infolist()]))
`,
                out,
            ),
        ) as [string, string, number[], number][];
        expect(listing.map((l) => l[0])).toEqual(entries.map((e) => e.name));
        listing.forEach(([name, hash, date, utf8], i) => {
            expect(hash, name).toBe(sha(entries[i]!.data));
            expect(date).toEqual([2026, 11, 4, 18, 30]);
            expect(utf8).toBe(0x800);
        });
    });

    it.skipIf(!hasUnzip)('writes archives that unzip -t accepts', () => {
        const out = join(work, 'ours-unzip.zip');
        writeFileSync(out, writeZip(manyEntries()));
        const r = spawnSync('unzip', ['-tq', out], { encoding: 'utf8' });
        expect(r.status, r.stdout + r.stderr).toBe(0);
    });
});
