import { readdirSync, readFileSync } from 'node:fs';
import Ajv2020 from 'ajv/dist/2020.js';
import { describe, expect, it } from 'vitest';

import { createDesignPackage, createFontPackage, isStrictPathData, normalizeSvgPathData, writeOefPackage } from '../src/index.js';
import {
    FIXED_DATES,
    exampleDesign,
    exampleDesignMetadata,
    exampleFont,
    exampleFontMetadata,
    packageRoot,
} from './helpers/examples.js';
import { entriesOf, json, packedTestDesignPackage, packedTestFontPackage } from './helpers/packed-fixtures.js';

type Loose = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const SCHEMA_DIR = `${packageRoot}schemas/`;
const ID = {
    common: 'urn:oef:0.1:schema:common',
    manifest: 'urn:oef:0.1:schema:manifest',
    metadata: 'urn:oef:0.1:schema:metadata',
    design: 'urn:oef:0.1:schema:design',
    font: 'urn:oef:0.1:schema:font',
};

// strictRequired is off: "required" lists members whose schemas live in a referenced definition.
const ajv = new Ajv2020({ strict: true, strictRequired: false, allErrors: true });
const files = readdirSync(SCHEMA_DIR).filter((f) => f.endsWith('.schema.json'));
for (const f of files) ajv.addSchema(JSON.parse(readFileSync(SCHEMA_DIR + f, 'utf8')) as object);

function check(id: string, value: unknown): { valid: boolean; errors: string } {
    const validate = ajv.getSchema(id);
    if (!validate) throw new Error(`schema ${id} not found`);
    const valid = validate(value) as boolean;
    return { valid, errors: JSON.stringify(validate.errors?.slice(0, 5), null, 1) };
}

describe('schemas', () => {
    it('are all present, compile in strict mode and use URN ids', () => {
        expect(files.sort()).toEqual([
            'oef-common.schema.json',
            'oef-design.schema.json',
            'oef-font.schema.json',
            'oef-manifest.schema.json',
            'oef-metadata.schema.json',
        ]);
        for (const id of Object.values(ID)) expect(ajv.getSchema(id), id).toBeDefined();
        for (const f of files) {
            const s = JSON.parse(readFileSync(SCHEMA_DIR + f, 'utf8')) as Loose;
            expect(s.$schema).toBe('https://json-schema.org/draft/2020-12/schema');
            expect(s.$id).toMatch(/^urn:oef:0\.1:schema:[a-z]+$/);
        }
    });

    it('accept the examples', () => {
        for (const [id, value] of [
            [ID.design, exampleDesign()],
            [ID.font, exampleFont()],
            [ID.metadata, exampleDesignMetadata()],
            [ID.metadata, exampleFontMetadata()],
            [ID.metadata, {}],
        ] as const) {
            const r = check(id, value);
            expect(r.valid, `${id}: ${r.errors}`).toBe(true);
        }
    });

    it('accept the manifests the library writes', () => {
        const parts = [
            { path: 'thumbnail.png', mediaType: 'image/png', role: 'thumbnail' as const, data: new Uint8Array(0) },
            { path: 'extensions/example.x/a.json', mediaType: 'application/json', role: 'extension' as const, data: new Uint8Array(0) },
        ];
        for (const pkg of [
            createDesignPackage(exampleDesign(), { ...FIXED_DATES, parts }),
            createFontPackage(exampleFont(), { ...FIXED_DATES, extensionsRequired: ['example.x'] }),
        ]) {
            const r = check(ID.manifest, pkg.manifest);
            expect(r.valid, r.errors).toBe(true);
        }
    });

    it('accept the packed documents and manifests the library writes (SPEC.md §5.5)', () => {
        for (const pkg of [packedTestDesignPackage(), packedTestFontPackage()]) {
            const entries = entriesOf(writeOefPackage(pkg));
            const doc = json(entries.get(pkg.manifest.document)!);
            expect(JSON.stringify(doc)).toContain('"packed":{"part":"stitches.bin"');
            const r = check(pkg.type === 'design' ? ID.design : ID.font, doc);
            expect(r.valid, r.errors).toBe(true);
            const m = check(ID.manifest, json(entries.get('manifest.json')!));
            expect(m.valid, m.errors).toBe(true);
        }
    });

    it('reject packed programs that also have ops, or an incomplete reference', () => {
        const packed = { part: 'stitches.bin', offset: 0, length: 4 };
        const withProgram = (program: unknown): Loose => {
            const d = exampleDesign() as unknown as Loose;
            d.objects[6].stitches = program;
            return d;
        };
        expect(check(ID.design, withProgram({ packed })).valid).toBe(true);
        expect(check(ID.design, withProgram({ packed, ops: [] })).valid).toBe(false);
        expect(check(ID.design, withProgram({})).valid).toBe(false);
        expect(check(ID.design, withProgram({ packed: { part: 'stitches.bin', offset: 0 } })).valid).toBe(false);
        expect(check(ID.design, withProgram({ packed: { ...packed, offset: -1 } })).valid).toBe(false);
        expect(check(ID.design, withProgram({ packed: { ...packed, length: 1.5 } })).valid).toBe(false);
        expect(check(ID.design, withProgram({ packed: { ...packed, part: '' } })).valid).toBe(false);
    });

    it('accept unknown object types, unknown ops and unknown members (SPEC.md §10)', () => {
        const d = exampleDesign() as unknown as Loose;
        d['x-future'] = { anything: [1, 'two'] };
        d.threads[0]['x-future'] = true;
        d.objects.push({ id: 'future', type: 'chenille', loops: [[0, 0]], stitches: { ops: [{ op: 'beads', strand: 3 }] } });
        d.objects[6].stitches.ops.push({ op: 'laser', power: 2 });
        d.objects[0].params['x-future'] = 1;
        const r = check(ID.design, d);
        expect(r.valid, r.errors).toBe(true);
    });

    type Broken = [name: string, id: string, make: () => unknown];
    const design = (f: (d: Loose) => void) => () => {
        const d = exampleDesign() as unknown as Loose;
        f(d);
        return d;
    };
    const font = (f: (d: Loose) => void) => () => {
        const d = exampleFont() as unknown as Loose;
        f(d);
        return d;
    };
    const broken: Broken[] = [
        ['design without unitsPerMm', ID.design, design((d) => delete d.unitsPerMm)],
        ['design with unitsPerMm 0', ID.design, design((d) => (d.unitsPerMm = 0))],
        ['relative path data', ID.design, design((d) => (d.objects[0].path = 'M 0 0 l 10 0'))],
        ['implicit repetition', ID.design, design((d) => (d.objects[0].path = 'M 0 0 L 1 1 2 2'))],
        ['thread colour', ID.design, design((d) => (d.threads[0].color = 'red'))],
        ['satin without rails or centerline', ID.design, design((d) => delete d.objects[1].rails)],
        ['run without thread', ID.design, design((d) => delete d.objects[0].thread)],
        ['even repeats', ID.design, design((d) => (d.objects[0].params.repeats = 2))],
        ['xy with one entry', ID.design, design((d) => (d.objects[6].stitches.ops[1].xy = [1]))],
        ['colour op without thread', ID.design, design((d) => delete d.objects[4].stitches.ops[0].thread)],
        ['stitches object without stitches', ID.design, design((d) => delete d.objects[6].stitches)],
        ['group child without id', ID.design, design((d) => delete d.objects[5].children[0].id)],
        ['object id too long', ID.design, design((d) => (d.objects[0].id = 'x'.repeat(129)))],
        ['bad digest', ID.design, design((d) => (d.objects[4].stitches.sourceDigest = 'sha256:xyz'))],
        ['bad extension namespace', ID.design, design((d) => (d.extensions = { Bad: 1 }))],
        ['applique stage true', ID.design, design((d) => (d.objects[3].params.cover = true))],
        ['unknown fillRule', ID.design, design((d) => (d.objects[2].fillRule = 'winding'))],
        ['stitch font without stitchSizes', ID.font, font((f) => delete f.stitchSizes)],
        ['font without colour layers', ID.font, font((f) => (f.threads = []))],
        ['object glyph without advance', ID.font, font((f) => delete f.glyphs[3].advance)],
        ['stitch set without program', ID.font, font((f) => delete f.glyphs[0].stitches[0].program)],
        ['kerning pair of two', ID.font, font((f) => (f.kerning.pairs[0] = ['L', 'T']))],
        ['code point out of range', ID.font, font((f) => (f.glyphs[0].unicode = [0x110000]))],
        ['manifest role extension without namespace', ID.manifest, () => ({
            oef: '0.1', type: 'design', document: 'design.json', generator: { name: 'x' },
            parts: [{ path: 'extensions/a/b.json', mediaType: 'application/json', role: 'extension' }],
        })],
        ['manifest with an unsafe part path', ID.manifest, () => ({
            oef: '0.1', type: 'design', document: 'design.json', generator: { name: 'x' },
            parts: [{ path: '../x', mediaType: 'application/json', role: 'asset' }],
        })],
        ['manifest whose document does not match its type', ID.manifest, () => ({
            oef: '0.1', type: 'font', document: 'design.json', generator: { name: 'x' }, parts: [],
        })],
        ['manifest listing mimetype', ID.manifest, () => ({
            oef: '0.1', type: 'design', document: 'design.json', generator: { name: 'x' },
            parts: [{ path: 'mimetype', mediaType: 'text/plain', role: 'asset' }],
        })],
        ['metadata permission not a boolean', ID.metadata, () => ({ permissions: { commercialUse: 'yes' } })],
        ['metadata provenance without action', ID.metadata, () => ({ provenance: [{ date: '2026-11-04T18:30:00Z' }] })],
    ];
    it.each(broken)('reject %s', (_name, id, make) => {
        expect(check(id, make()).valid).toBe(false);
    });
});

describe('the pathData pattern', () => {
    const common = JSON.parse(readFileSync(`${SCHEMA_DIR}oef-common.schema.json`, 'utf8')) as Loose;
    const pattern = new RegExp(common.$defs.pathData.pattern as string, 'u');

    it('agrees with parsePathData', () => {
        const samples = [
            'M 0 0 L 100 0 C 120 0 140 20 140 40 L 0 40 Z',
            '  M -1.5,2e3 , L 1E-7 -0 Q 1 2 3 4 Z M 5 5  ',
            'M 0 0 M 1 1',
            '',
            'L 0 0',
            'M 0 0 L 1 1 2 2',
            'm 0 0',
            'M 0 0 H 1',
            'M +1 0',
            'M .5 0',
            'M 01 0',
            'M 0 0 Z L 1 1',
            'M 0 0 Z Z',
            'M0 0',
            ', M 0 0',
            'M 0 0,',
            'M 0 0 C 1 2 3 4 5',
        ];
        for (const s of samples) expect(pattern.test(s), JSON.stringify(s)).toBe(isStrictPathData(s));
    });

    it('agrees on normalised SVG paths', () => {
        for (const d of ['m 1 1 h 5 v 5 z m 10 10 a 5 5 0 1 1 3 3', 'M0,0Q5,5,10,0T20,0S30,10,40,0']) {
            expect(pattern.test(normalizeSvgPathData(d))).toBe(true);
        }
    });

    it('stays fast on long paths, valid or not', () => {
        const long = `M 0 0${' L 1.5 -2.25 C 1 2 3 4 5 6'.repeat(20000)}`;
        let t = performance.now();
        expect(pattern.test(long)).toBe(true);
        expect(pattern.test(`${long} L 1`)).toBe(false);
        expect(performance.now() - t).toBeLessThan(2000);
        t = performance.now();
        expect(check(ID.design, { unitsPerMm: 1, threads: [], objects: [{ id: 'a', type: 'run', thread: 't', path: long }] }).valid).toBe(true);
        expect(performance.now() - t).toBeLessThan(2000);
    });
});
