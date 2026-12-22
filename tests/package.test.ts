import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

import {
    OEF_MEDIA_TYPE,
    OefError,
    OefValidationError,
    ZipReader,
    createDesignPackage,
    createFontPackage,
    dosDateTime,
    readOefDesign,
    readOefFont,
    readOefPackage,
    refreshManifest,
    sniffOefType,
    validatePackage,
    writeOefPackage,
    writeZip,
    type OefBinaryPart,
    type OefDesignPackage,
    type OefManifest,
    type OefObject,
    type OefStitchOp,
} from '../src/index.js';
import {
    FIXED_DATES,
    TEST_GENERATOR,
    exampleDesign,
    exampleDesignMetadata,
    exampleFont,
    exampleFontMetadata,
} from './helpers/examples.js';

const enc = (s: string): Uint8Array => new TextEncoder().encode(s);
const PNG = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52);

function designPackage(parts: OefBinaryPart[] = []): OefDesignPackage {
    return createDesignPackage(exampleDesign(), { metadata: exampleDesignMetadata(), generator: TEST_GENERATOR, ...FIXED_DATES, parts });
}

function fontPackage() {
    return createFontPackage(exampleFont(), { metadata: exampleFontMetadata(), generator: TEST_GENERATOR, ...FIXED_DATES });
}

/** A package archive with hand-picked entries, for testing the reader. */
function archive(entries: Record<string, unknown>, options: { mimetypeFirst?: boolean; mime?: string } = {}): Uint8Array {
    const list = Object.entries(entries).map(([name, value]) => ({
        name,
        data: value instanceof Uint8Array ? value : enc(typeof value === 'string' ? value : JSON.stringify(value)),
    }));
    const mimetype = { name: 'mimetype', data: enc(options.mime ?? OEF_MEDIA_TYPE.design), compression: 'store' as const };
    return writeZip(options.mimetypeFirst === false ? [...list, mimetype] : [mimetype, ...list]);
}

function minimalManifest(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
        oef: '0.1',
        type: 'design',
        document: 'design.json',
        generator: { name: 'test' },
        parts: [
            { path: 'metadata.json', mediaType: 'application/json', role: 'metadata' },
            { path: 'design.json', mediaType: 'application/json', role: 'document' },
        ],
        ...overrides,
    };
}

const minimalDesign = { unitsPerMm: 10, threads: [], objects: [] };

describe('createDesignPackage / createFontPackage', () => {
    it('builds a manifest that lists every part and namespace', () => {
        const pkg = designPackage([
            { path: 'thumbnail.png', mediaType: 'image/png', role: 'thumbnail', data: PNG },
            { path: 'extensions/example.state/view.json', mediaType: 'application/json', role: 'extension', data: enc('{}') },
        ]);
        expect(pkg.manifest).toEqual({
            oef: '0.1',
            type: 'design',
            document: 'design.json',
            generator: TEST_GENERATOR,
            created: FIXED_DATES.created,
            modified: FIXED_DATES.modified,
            parts: [
                { path: 'metadata.json', mediaType: 'application/json', role: 'metadata' },
                { path: 'design.json', mediaType: 'application/json', role: 'document' },
                { path: 'thumbnail.png', mediaType: 'image/png', role: 'thumbnail' },
                { path: 'extensions/example.state/view.json', mediaType: 'application/json', role: 'extension', namespace: 'example.state' },
            ],
            extensionsUsed: ['example.state', 'example.viewer'],
        });
        expect(Object.keys(pkg.manifest)).toEqual(['oef', 'type', 'document', 'generator', 'created', 'modified', 'parts', 'extensionsUsed']);
        expect(validatePackage(pkg)).toEqual([]);
    });

    it('defaults the generator to this library and the dates to now, and can leave dates out', () => {
        const pkg = createFontPackage(exampleFont());
        expect(pkg.manifest.generator.name).toBe('@threadready/oef');
        expect(pkg.manifest.created).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
        expect(pkg.manifest.modified).toBe(pkg.manifest.created);
        expect(pkg.metadata).toEqual({});
        const undated = createFontPackage(exampleFont(), { created: null, modified: null, extensionsRequired: ['example.x'] });
        expect(undated.manifest.created).toBeUndefined();
        expect(undated.manifest.extensionsRequired).toEqual(['example.x']);
        expect(validatePackage(fontPackage())).toEqual([]);
    });

    it('gathers extension namespaces from metadata, threads, objects, ops and glyphs but not from inside extension data', () => {
        const doc = exampleFont();
        doc.threads[0]!.extensions = { 'a.thread': 1 };
        doc.glyphs[0]!.extensions = { 'b.glyph': { extensions: { 'not.this': 1 } } };
        doc.glyphs[0]!.stitches![0]!.program.extensions = { 'c.program': true };
        const pkg = createFontPackage(doc, { metadata: { extensions: { 'd.meta': 1 } } });
        expect(pkg.manifest.extensionsUsed).toEqual(['a.thread', 'b.glyph', 'c.program', 'd.meta']);
    });
});

describe('writeOefPackage / readOefPackage', () => {
    it('round-trips the example design and font', () => {
        for (const pkg of [designPackage(), fontPackage()]) {
            const bytes = writeOefPackage(pkg);
            const back = readOefPackage(bytes);
            expect(back.type).toBe(pkg.type);
            expect(back.document).toEqual(pkg.document);
            expect(back.metadata).toEqual(pkg.metadata);
            expect(back.manifest).toEqual(pkg.manifest);
            expect(back.parts).toEqual([]);
            expect(Buffer.compare(writeOefPackage(back), bytes)).toBe(0);
        }
    });

    it('writes mimetype first and stored, so the media type sits at offset 38', () => {
        for (const [pkg, type] of [[designPackage(), 'design'], [fontPackage(), 'font']] as const) {
            const bytes = writeOefPackage(pkg);
            const view = new DataView(bytes.buffer);
            expect(view.getUint32(0, true)).toBe(0x04034b50);
            expect(view.getUint16(8, true)).toBe(0);
            expect(view.getUint16(28, true)).toBe(0);
            expect(new TextDecoder().decode(bytes.subarray(30, 38))).toBe('mimetype');
            expect(new TextDecoder().decode(bytes.subarray(38, 38 + OEF_MEDIA_TYPE[type].length))).toBe(OEF_MEDIA_TYPE[type]);
            expect(sniffOefType(bytes.subarray(0, 70))).toBe(type);
            const names = new ZipReader(bytes).entries.map((e) => e.name);
            // The example design has a stitch program long enough to pack (SPEC.md §5.5); the example font does not.
            const packed = type === 'design' ? ['stitches.bin'] : [];
            expect(names).toEqual(['mimetype', 'manifest.json', 'metadata.json', `${type}.json`, ...packed]);
            const unpacked = new ZipReader(writeOefPackage(pkg, { packStitches: false })).entries.map((e) => e.name);
            expect(unpacked).toEqual(['mimetype', 'manifest.json', 'metadata.json', `${type}.json`]);
        }
    });

    it('is deterministic, with ZIP timestamps from manifest.modified', () => {
        const a = writeOefPackage(designPackage());
        expect(writeOefPackage(designPackage())).toEqual(a);
        const { date, time } = dosDateTime(FIXED_DATES.modified);
        const v = new DataView(a.buffer);
        expect([v.getUint16(10, true), v.getUint16(12, true)]).toEqual([time, date]);
        const undated = createDesignPackage(exampleDesign(), { created: null, modified: null });
        const b = new DataView(writeOefPackage(undated).buffer);
        expect([b.getUint16(10, true), b.getUint16(12, true)]).toEqual([0, 0x21]);
    });

    it('stores already-compressed parts and deflates JSON, and can be told otherwise', () => {
        const pkg = designPackage([
            { path: 'thumbnail.png', mediaType: 'image/png', role: 'thumbnail', data: PNG },
            { path: 'assets/notes.txt', mediaType: 'text/plain', role: 'asset', data: enc('note '.repeat(200)) },
        ]);
        const zip = new ZipReader(writeOefPackage(pkg));
        expect(zip.get('thumbnail.png')!.method).toBe(0);
        expect(zip.get('assets/notes.txt')!.method).toBe(8);
        expect(zip.get('design.json')!.method).toBe(8);
        const stored = new ZipReader(writeOefPackage(pkg, { compression: 'store' }));
        expect(stored.entries.every((e) => e.method === 0)).toBe(true);
        const chosen = new ZipReader(writeOefPackage(pkg, { compression: (path) => (path === 'design.json' ? 'store' : undefined) }));
        expect(chosen.get('design.json')!.method).toBe(0);
        expect(chosen.get('metadata.json')!.method).toBe(8);
    });

    it('writes compact JSON by default and indented JSON when asked', () => {
        const compact = new ZipReader(writeOefPackage(designPackage()));
        expect(new TextDecoder().decode(compact.read('metadata.json'))).not.toContain('\n');
        const pretty = new ZipReader(writeOefPackage(designPackage(), { pretty: true }));
        expect(new TextDecoder().decode(pretty.read('metadata.json'))).toContain('\n  "title"');
    });

    it('regenerates parts and extensionsUsed, keeping extensionsRequired and unknown members', () => {
        const pkg = designPackage([{ path: 'assets/a.bin', mediaType: 'application/octet-stream', role: 'asset', data: enc('a') }]);
        const manifest = pkg.manifest as OefManifest & Record<string, unknown>;
        manifest.parts = [{ path: 'assets/a.bin', mediaType: 'application/octet-stream', role: 'asset', ...{ futureMember: 'kept' } }];
        manifest.extensionsUsed = ['bogus.namespace'];
        manifest.extensionsRequired = ['example.viewer'];
        manifest['x-future'] = { keep: true };
        const back = readOefPackage(writeOefPackage(pkg));
        const m = back.manifest as OefManifest & Record<string, unknown>;
        expect(m.parts.map((p) => p.path)).toEqual(['metadata.json', 'design.json', 'assets/a.bin']);
        expect(m.parts[2]).toEqual({ path: 'assets/a.bin', mediaType: 'application/octet-stream', role: 'asset', futureMember: 'kept' });
        expect(m.extensionsUsed).toEqual(['example.viewer']);
        expect(m.extensionsRequired).toEqual(['example.viewer']);
        expect(m['x-future']).toEqual({ keep: true });
        expect(refreshManifest(back)).toEqual(back.manifest);
    });

    it('keeps unknown members, object types, ops and parts through read and write (SPEC.md §10.2)', () => {
        const doc = exampleDesign() as unknown as Record<string, unknown> & { objects: OefObject[]; threads: Record<string, unknown>[] };
        doc['x-future-root'] = { a: [1, 2, 3] };
        doc.threads[0]!['x-future-thread'] = 'kept';
        const unknownObject = {
            id: 'future',
            type: 'chenille',
            thread: 't1',
            loops: [[0, 0, 5, 5]],
            stitches: { sourceDigest: `sha256:${'1'.repeat(64)}`, ops: [{ op: 'stitch', xy: [0, 0, 5, 5] }] },
        };
        doc.objects.splice(2, 0, unknownObject as unknown as OefObject);
        const futureOp = { op: 'beads', xy: [1, 2], colour: 'red' } as unknown as OefStitchOp;
        const stitches = doc.objects.find((o) => o.type === 'stitches')!;
        stitches.stitches!.ops.splice(1, 0, futureOp);
        (doc.objects[0] as unknown as Record<string, unknown>)['x-future-member'] = { nested: true };

        const pkg = createDesignPackage(doc as never, {
            ...FIXED_DATES,
            metadata: { title: 'x', 'x-future-meta': 1 } as never,
            parts: [{ path: 'future/thing.bin', mediaType: 'application/x-future', role: 'futurerole' as never, data: Uint8Array.of(1, 2, 3) }],
        });
        const bytes = writeOefPackage(pkg);
        const back = readOefDesign(bytes);
        expect(back.document).toEqual(doc);
        expect(back.document.objects[2]).toEqual(unknownObject);
        expect(back.document.objects.find((o) => o.type === 'stitches')!.stitches!.ops[1]).toEqual(futureOp);
        expect((back.metadata as Record<string, unknown>)['x-future-meta']).toBe(1);
        expect(back.parts).toEqual([{ path: 'future/thing.bin', mediaType: 'application/x-future', role: 'futurerole', data: Uint8Array.of(1, 2, 3) }]);
        expect(writeOefPackage(back)).toEqual(bytes);
    });

    it('keeps entries the manifest does not list, guessing their role, and warns', () => {
        const warnings: string[] = [];
        const bytes = archive({
            'manifest.json': minimalManifest(),
            'metadata.json': {},
            'design.json': minimalDesign,
            'thumbnail.png': PNG,
            'extensions/example.x/data.json': '{}',
            'previews/front.svg': '<svg/>',
            'notes/readme.txt': 'hello',
        });
        const pkg = readOefPackage(bytes, { onWarning: (m) => warnings.push(m) });
        expect(pkg.parts.map((p) => [p.path, p.role, p.mediaType, p.namespace])).toEqual([
            ['thumbnail.png', 'thumbnail', 'image/png', undefined],
            ['extensions/example.x/data.json', 'extension', 'application/json', 'example.x'],
            ['previews/front.svg', 'preview', 'image/svg+xml', undefined],
            ['notes/readme.txt', 'asset', 'text/plain', undefined],
        ]);
        expect(warnings.filter((w) => w.includes('not listed'))).toHaveLength(4);
        const rewritten = readOefPackage(writeOefPackage(pkg));
        expect(rewritten.manifest.parts.map((p) => p.path)).toContain('notes/readme.txt');
        expect(rewritten.manifest.extensionsUsed).toEqual(['example.x']);
    });

    it('warns when the manifest lists a part that is missing', () => {
        const warnings: string[] = [];
        const manifest = minimalManifest();
        (manifest.parts as unknown[]).push({ path: 'assets/gone.png', mediaType: 'image/png', role: 'asset' });
        readOefPackage(archive({ 'manifest.json': manifest, 'metadata.json': {}, 'design.json': minimalDesign }), { onWarning: (m) => warnings.push(m) });
        expect(warnings).toEqual(['manifest.parts lists "assets/gone.png", which is not in the archive']);
    });

    it('refuses part paths it would collide with or that are unsafe, and non-finite numbers', () => {
        expect(() => writeOefPackage(designPackage([{ path: 'design.json', mediaType: 'x', role: 'asset', data: enc('') }]))).toThrow(/reserved/);
        expect(() => writeOefPackage(designPackage([{ path: '../up', mediaType: 'x', role: 'asset', data: enc('') }]))).toThrow(/"\.\." segment/);
        expect(() =>
            writeOefPackage(designPackage([
                { path: 'a', mediaType: 'x', role: 'asset', data: enc('') },
                { path: 'a', mediaType: 'x', role: 'asset', data: enc('') },
            ])),
        ).toThrow(/Duplicate/);
        const pkg = designPackage();
        pkg.document.objects[0]!.transform = [1, 0, 0, NaN, 0, 0];
        expect(() => writeOefPackage(pkg)).toThrow(/design\.json\/objects\/0\/transform\/3: NaN is not a finite number/);
        const mismatched = designPackage();
        mismatched.manifest.type = 'font';
        expect(() => writeOefPackage(mismatched)).toThrow(/manifest\.type/);
    });
});

describe('readOefPackage checks', () => {
    const basic = (manifest: Record<string, unknown> = minimalManifest(), extra: Record<string, unknown> = {}) =>
        archive({ 'manifest.json': manifest, 'metadata.json': {}, 'design.json': minimalDesign, ...extra });

    it('refuses an unknown major version and other 0.x minors unless allowed', () => {
        expect(() => readOefPackage(basic(minimalManifest({ oef: '1.0' })))).toThrow(/major version 0/);
        expect(() => readOefPackage(basic(minimalManifest({ oef: '2.3' })))).toThrow(/not supported/);
        expect(() => readOefPackage(basic(minimalManifest({ oef: '0.0' })))).toThrow(/not supported/);
        expect(() => readOefPackage(basic(minimalManifest({ oef: '0.2' })))).toThrow(/allowNewerMinor/);
        expect(() => readOefPackage(basic(minimalManifest({ oef: 'one' })))).toThrow(/"<major>.<minor>"/);
        expect(() => readOefPackage(basic(minimalManifest({ oef: undefined })))).toThrow(/"<major>.<minor>"/);
        const warnings: string[] = [];
        const pkg = readOefPackage(basic(minimalManifest({ oef: '0.2' })), { allowNewerMinor: true, onWarning: (w) => warnings.push(w) });
        expect(pkg.manifest.oef).toBe('0.2');
        expect(warnings[0]).toMatch(/newer than 0\.1/);
    });

    it('checks that the mimetype, manifest type and reader agree', () => {
        expect(() => readOefPackage(basic(minimalManifest({ type: 'font', document: 'font.json' })))).toThrow(/mimetype" says design/);
        expect(() => readOefFont(writeOefPackage(designPackage()))).toThrow(/Expected a font package/);
        expect(() => readOefDesign(writeOefPackage(fontPackage()))).toThrow(/Expected a design package/);
        expect(readOefFont(writeOefPackage(fontPackage())).document.family).toBe('OEF Sample Block');
        expect(() => readOefPackage(archive({ 'manifest.json': minimalManifest() }, { mime: 'application/zip' }))).toThrow(/unknown media type/);
        expect(() => readOefPackage(writeZip([{ name: 'a.txt', data: enc('x') }]))).toThrow(/no "mimetype" entry/);
    });

    it('enforces the mimetype placement rules, or warns when not strict', () => {
        const misplaced = archive({ 'manifest.json': minimalManifest(), 'metadata.json': {}, 'design.json': minimalDesign }, { mimetypeFirst: false });
        expect(() => readOefPackage(misplaced)).toThrow(/must be the first entry/);
        const warnings: string[] = [];
        expect(readOefPackage(misplaced, { strict: false, onWarning: (w) => warnings.push(w) }).type).toBe('design');
        expect(warnings).toContain('"mimetype" must be the first entry in the archive');
        const deflated = writeZip(
            [
                { name: 'mimetype', data: enc(OEF_MEDIA_TYPE.design), compression: 'deflate' },
                { name: 'manifest.json', data: enc(JSON.stringify(minimalManifest())) },
                { name: 'metadata.json', data: enc('{}') },
                { name: 'design.json', data: enc(JSON.stringify(minimalDesign)) },
            ],
            { storeIfLarger: false },
        );
        expect(() => readOefPackage(deflated)).toThrow(/must be stored/);
        expect(sniffOefType(deflated)).toBeNull();
    });

    it('requires manifest, document and their required members; metadata unless lenient', () => {
        expect(() => readOefPackage(archive({ 'metadata.json': {}, 'design.json': minimalDesign }))).toThrow(/no manifest\.json/);
        expect(() => readOefPackage(archive({ 'manifest.json': minimalManifest(), 'metadata.json': {} }))).toThrow(/has no design\.json/);
        expect(() => readOefPackage(basic(minimalManifest(), { 'design.json': { unitsPerMm: 10, objects: {} } }))).toThrow(
            /"threads" is missing, "objects" must be an array/,
        );
        const noMeta = archive({ 'manifest.json': minimalManifest(), 'design.json': minimalDesign });
        expect(() => readOefPackage(noMeta)).toThrow(/no metadata\.json/);
        expect(readOefPackage(noMeta, { strict: false }).metadata).toEqual({});
        expect(() => readOefPackage(basic(minimalManifest({ document: 'font.json' })))).toThrow(/manifest\.document must be "design\.json"/);
    });

    it('rejects JSON parts with a BOM, malformed UTF-8 or JSON, too much nesting, or the wrong top-level type', () => {
        const bom = Uint8Array.from([0xef, 0xbb, 0xbf, ...enc('{}')]);
        expect(() => readOefPackage(basic(minimalManifest(), { 'metadata.json': bom }))).toThrow(/byte order mark/);
        expect(() => readOefPackage(basic(minimalManifest(), { 'metadata.json': Uint8Array.of(0x7b, 0xff, 0x7d) }))).toThrow(/not valid UTF-8/);
        expect(() => readOefPackage(basic(minimalManifest(), { 'metadata.json': '{"a":' }))).toThrow(/metadata\.json is not valid JSON/);
        expect(() => readOefPackage(basic(minimalManifest(), { 'metadata.json': '[]' }))).toThrow(/must hold a JSON object/);
        const deep = `{"unitsPerMm":10,"threads":[],"objects":[],"x":${'['.repeat(300)}${']'.repeat(300)}}`;
        expect(() => readOefPackage(basic(minimalManifest(), { 'design.json': deep }))).toThrow(/nests 301 levels/);
        expect(readOefPackage(basic(minimalManifest(), { 'design.json': deep }), { maxJsonDepth: 400 }).type).toBe('design');
        const braces = '{"unitsPerMm":10,"threads":[],"objects":[],"s":"[[[[{{{{\\"]]]"}';
        expect(readOefPackage(basic(minimalManifest(), { 'design.json': braces }), { maxJsonDepth: 3 }).type).toBe('design');
    });

    it('validates on request', () => {
        const pkg = designPackage();
        pkg.document.objects[0]!.thread = 'missing';
        const bytes = writeOefPackage(pkg);
        expect(readOefPackage(bytes).type).toBe('design');
        let error: unknown;
        try {
            readOefPackage(bytes, { validate: true });
        } catch (e) {
            error = e;
        }
        expect(error).toBeInstanceOf(OefValidationError);
        expect((error as OefValidationError).issues).toContainEqual(
            expect.objectContaining({ severity: 'error', part: 'design.json', path: '/objects/0/thread' }),
        );
        expect((error as Error).message).toMatch(/design\.json#\/objects\/0\/thread: thread "missing" is not defined/);
        expect(error).toBeInstanceOf(OefError);
    });

    it('passes ZIP limits through', () => {
        expect(() => readOefPackage(writeOefPackage(designPackage()), { maxEntrySize: 100 })).toThrow(/more than the limit of 100/);
    });
});

describe('sniffOefType', () => {
    it('identifies packages from their first bytes and nothing else', () => {
        expect(sniffOefType(writeOefPackage(designPackage()))).toBe('design');
        expect(sniffOefType(writeOefPackage(fontPackage()).subarray(0, 66))).toBe('font');
        expect(sniffOefType(writeOefPackage(designPackage()).subarray(0, 60))).toBeNull();
        expect(sniffOefType(writeZip([{ name: 'mimetype', data: enc('application/epub+zip'), compression: 'store' }]))).toBeNull();
        expect(sniffOefType(writeZip([{ name: 'mimetype', data: enc(`${OEF_MEDIA_TYPE.font}x`), compression: 'store' }]))).toBeNull();
        expect(sniffOefType(writeZip([{ name: 'other', data: enc(OEF_MEDIA_TYPE.font), compression: 'store' }]))).toBeNull();
        expect(sniffOefType(new Uint8Array(100))).toBeNull();
        expect(sniffOefType(new Uint8Array(3))).toBeNull();
    });
});

describe('interoperability', () => {
    const hasPython = spawnSync('python3', ['-c', 'import zipfile'], { encoding: 'utf8' }).status === 0;

    it.skipIf(!hasPython)('writes packages Python reads, with mimetype first and stored', () => {
        const dir = mkdtempSync(join(tmpdir(), 'oef-pkg-'));
        try {
            const file = join(dir, 'example.oed');
            writeFileSync(file, writeOefPackage(designPackage([{ path: 'thumbnail.png', mediaType: 'image/png', role: 'thumbnail', data: PNG }])));
            const script = `
import zipfile, json, sys
with zipfile.ZipFile(sys.argv[1]) as z:
    assert z.testzip() is None
    first = z.infolist()[0]
    print(json.dumps({"first": first.filename, "method": first.compress_type, "extra": len(first.extra),
        "mimetype": z.read("mimetype").decode(), "units": json.loads(z.read("design.json"))["unitsPerMm"],
        "names": z.namelist()}))
`;
            const r = spawnSync('python3', ['-I', '-c', script, file], { encoding: 'utf8' });
            expect(r.status, r.stderr).toBe(0);
            expect(JSON.parse(r.stdout)).toEqual({
                first: 'mimetype',
                method: 0,
                extra: 0,
                mimetype: OEF_MEDIA_TYPE.design,
                units: 10,
                names: ['mimetype', 'manifest.json', 'metadata.json', 'design.json', 'stitches.bin', 'thumbnail.png'],
            });
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });
});
