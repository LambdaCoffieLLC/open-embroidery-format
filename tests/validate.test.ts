import { describe, expect, it } from 'vitest';

import {
    createDesignPackage,
    hasErrors,
    objectDigest,
    validateDesignDocument,
    validateFontDocument,
    validateManifest,
    validateMetadata,
    validatePackage,
    writeOefPackage,
    type OefIssue,
    type OefPackage,
} from '../src/index.js';
import { FIXED_DATES, exampleDesign, exampleDesignMetadata, exampleFont, exampleFontMetadata } from './helpers/examples.js';
import { entriesOf, json, packedTestDesignPackage, packedTestFontPackage } from './helpers/packed-fixtures.js';

// The examples, loosely typed so tests can break them.
type Loose = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const design = (): Loose => exampleDesign() as unknown as Loose;
const font = (): Loose => exampleFont() as unknown as Loose;

const find = (issues: OefIssue[], path: string, severity: OefIssue['severity']): OefIssue | undefined =>
    issues.find((i) => i.path === path && i.severity === severity);

function expectIssue(issues: OefIssue[], path: string, severity: OefIssue['severity'], message?: RegExp): void {
    const hit = find(issues, path, severity);
    expect(hit, `expected a ${severity} at ${path}; got ${JSON.stringify(issues, null, 1)}`).toBeDefined();
    if (message) expect(hit!.message).toMatch(message);
}

describe('the examples', () => {
    it('are clean: no errors and no warnings', () => {
        expect(validateDesignDocument(exampleDesign())).toEqual([]);
        expect(validateFontDocument(exampleFont())).toEqual([]);
        expect(validateMetadata(exampleDesignMetadata())).toEqual([]);
        expect(validateMetadata(exampleFontMetadata())).toEqual([]);
        expect(validatePackage(createDesignPackage(exampleDesign(), { metadata: exampleDesignMetadata(), ...FIXED_DATES }))).toEqual([]);
    });

    it('carry a current lettering cache digest', () => {
        const lettering = exampleDesign().objects.find((o) => o.type === 'lettering')!;
        expect(lettering.stitches!.sourceDigest).toBe(objectDigest(lettering));
    });
});

type Case = [name: string, mutate: (d: Loose) => void, path: string, severity: OefIssue['severity'], message?: RegExp];

const designCases: Case[] = [
    ['unitsPerMm 0', (d) => (d.unitsPerMm = 0), '/unitsPerMm', 'error', /greater than 0/],
    ['unitsPerMm missing', (d) => delete d.unitsPerMm, '/unitsPerMm', 'error', /required/],
    ['threads missing', (d) => delete d.threads, '/threads', 'error', /required/],
    ['objects not an array', (d) => (d.objects = {}), '/objects', 'error', /must be an array/],
    ['thread colour', (d) => (d.threads[0].color = 'navy'), '/threads/0/color', 'error', /#RRGGBB/],
    ['duplicate thread id', (d) => (d.threads[1].id = 't1'), '/threads/1/id', 'error', /duplicate thread id "t1"/],
    ['control character in an id', (d) => (d.objects[0].id = 'bor\u0007der'), '/objects/0/id', 'error', /control characters/],
    ['id too long', (d) => (d.objects[0].id = 'x'.repeat(129)), '/objects/0/id', 'error', /at most 128/],
    ['empty id', (d) => (d.objects[0].id = ''), '/objects/0/id', 'error', /must not be empty/],
    ['undefined thread', (d) => (d.objects[0].thread = 't9'), '/objects/0/thread', 'error', /thread "t9" is not defined/],
    ['run without thread', (d) => delete d.objects[0].thread, '/objects/0/thread', 'error', /required for a run/],
    ['relative path data', (d) => (d.objects[0].path = 'm 0 0 l 10 0'), '/objects/0/path', 'error', /not in the OEF subset/],
    ['implicit repetition', (d) => (d.objects[0].path = 'M 0 0 L 1 1 2 2'), '/objects/0/path', 'error', /implicitly/],
    ['run without path', (d) => delete d.objects[0].path, '/objects/0/path', 'error', /required/],
    ['even repeats', (d) => (d.objects[0].params.repeats = 2), '/objects/0/params/repeats', 'error', /odd/],
    ['NaN', (d) => (d.objects[0].params.stitchLength = NaN), '/objects/0/params/stitchLength', 'error', /finite/],
    ['Infinity in a stitch', (d) => (d.objects[6].stitches.ops[2].xy[3] = Infinity), '/objects/6/stitches/ops/2/xy/3', 'error', /finite/],
    ['satin without geometry', (d) => delete d.objects[1].rails, '/objects/1', 'error', /rails .* or a centerline/],
    ['one rail', (d) => d.objects[1].rails.pop(), '/objects/1/rails', 'error', /exactly two/],
    ['bad rung', (d) => (d.objects[1].rungs[0] = [1, 2, 3]), '/objects/1/rungs/0', 'error', /4 numbers/],
    ['tie without type', (d) => delete d.objects[1].tieIn.type, '/objects/1/tieIn/type', 'error', /required/],
    ['open fill shape', (d) => (d.objects[2].shape = 'M 0 0 L 10 0 L 10 10'), '/objects/2/shape', 'warning', /closed subpaths/],
    ['rowOffset out of range', (d) => (d.objects[2].params.rowOffset = 2), '/objects/2/params/rowOffset', 'error', /at most 1/],
    ['unknown fillRule', (d) => (d.objects[2].fillRule = 'winding'), '/objects/2/fillRule', 'warning', /unknown fillRule/],
    ['applique stage true', (d) => (d.objects[3].params.cover = true), '/objects/3/params/cover', 'error', /or false/],
    ['lettering without font', (d) => delete d.objects[4].font, '/objects/4/font', 'error', /required/],
    ['lettering size 0', (d) => (d.objects[4].size = 0), '/objects/4/size', 'error', /greater than 0/],
    ['colour op to an undefined thread', (d) => (d.objects[4].stitches.ops[0].thread = 'x'), '/objects/4/stitches/ops/0/thread', 'error', /not defined/],
    ['stale lettering cache', (d) => (d.objects[4].text = 'TIL'), '/objects/4/stitches/sourceDigest', 'warning', /stale/],
    ['cache without sourceDigest', (d) => delete d.objects[4].stitches.sourceDigest, '/objects/4/stitches', 'warning', /should carry sourceDigest/],
    ['malformed digest', (d) => (d.objects[4].stitches.sourceDigest = 'sha256:ABC'), '/objects/4/stitches/sourceDigest', 'error', /64 lowercase hex/],
    ['lettering without cache', (d) => delete d.objects[4].stitches, '/objects/4', 'warning', /should carry cached stitches/],
    ['letter override thread', (d) => (d.objects[4].letters[0].thread = 'tx'), '/objects/4/letters/0/thread', 'error', /not defined/],
    ['layerThreads value', (d) => (d.objects[4].layerThreads.L1 = 'tx'), '/objects/4/layerThreads/L1', 'error', /not defined/],
    ['path layout without a path', (d) => (d.objects[4].layout.kind = 'path'), '/objects/4/layout/path', 'error', /required/],
    ['bad transform', (d) => (d.objects[5].transform = [1, 0, 0, 1, 0]), '/objects/5/transform', 'error', /6 numbers/],
    ['degenerate transform', (d) => (d.objects[5].transform = [1, 2, 2, 4, 0, 0]), '/objects/5/transform', 'warning', /determinant/],
    ['duplicate id inside a group', (d) => (d.objects[5].children[1].id = 'border'), '/objects/5/children/1/id', 'error', /duplicate object id "border" \(first used at \/objects\/0\/id\)/],
    ['group without children', (d) => delete d.objects[5].children, '/objects/5/children', 'error', /required/],
    ['group with a thread', (d) => (d.objects[5].thread = 't1'), '/objects/5/thread', 'warning', /no thread of its own/],
    ['stitches object without stitches', (d) => delete d.objects[6].stitches, '/objects/6/stitches', 'error', /requires its stitches/],
    ['odd xy', (d) => d.objects[6].stitches.ops[1].xy.push(5), '/objects/6/stitches/ops/1/xy', 'error', /even number/],
    ['single-number xy', (d) => (d.objects[6].stitches.ops[1].xy = [5]), '/objects/6/stitches/ops/1/xy', 'error', /at least two/],
    ['xy of strings', (d) => (d.objects[6].stitches.ops[2].xy[0] = '400'), '/objects/6/stitches/ops/2/xy/0', 'error', /numbers/],
    ['applique role not a string', (d) => (d.objects[6].stitches.ops[2].applique = 1), '/objects/6/stitches/ops/2/applique', 'error', /must be a string/],
    ['unknown applique role', (d) => (d.objects[6].stitches.ops[2].applique = 'trim-here'), '/objects/6/stitches/ops/2/applique', 'warning', /unknown applique "trim-here"/],
    ['op without a name', (d) => (d.objects[6].stitches.ops[1] = { xy: [0, 0] }), '/objects/6/stitches/ops/1/op', 'error', /required/],
    ['source program with sourceDigest', (d) => (d.objects[6].stitches.sourceDigest = `sha256:${'a'.repeat(64)}`), '/objects/6/stitches/sourceDigest', 'warning', /not a cache/],
    ['unknown op', (d) => d.objects[6].stitches.ops.push({ op: 'laser' }, { op: 'laser' }), '/objects/6/stitches/ops/6', 'warning', /unknown op "laser" \(2 times\)/],
    ['unknown object type', (d) => d.objects.push({ id: 'n', type: 'chenille' }), '/objects/7/type', 'warning', /unknown object type "chenille"/],
    ['object without type', (d) => delete d.objects[0].type, '/objects/0/type', 'error', /required/],
    ['long stitch', (d) => (d.machine.maxStitchLength = 20), '/objects/6/stitches/ops/2/xy/2', 'warning', /maxStitchLength/],
    ['hoop without width', (d) => delete d.hoop.width, '/hoop/width', 'error', /required/],
    ['bad box', (d) => (d.bounds = [1, 2, 3]), '/bounds', 'error', /4 numbers/],
    ['bad namespace', (d) => (d.extensions = { Example: 1 }), '/extensions/Example', 'error', /not a valid namespace/],
    ['bad underlay', (d) => (d.objects[1].underlay[0] = 'center'), '/objects/1/underlay/0', 'error', /must be an object/],
    ['default satin spacing', (d) => (d.defaults.satin.spacing = -1), '/defaults/satin/spacing', 'error', /greater than 0/],
    ['design cache with a colour op to an unknown thread', (d) => (d.stitches = { ops: [{ op: 'color', thread: 'zz' }] }), '/stitches/ops/0/thread', 'error', /not defined/],
    ['stale design cache', (d) => (d.stitches = { sourceDigest: `sha256:${'b'.repeat(64)}`, ops: [] }), '/stitches/sourceDigest', 'warning', /stale/],
];

describe('validateDesignDocument', () => {
    it.each(designCases)('%s', (_name, mutate, path, severity, message) => {
        const d = design();
        mutate(d);
        expectIssue(validateDesignDocument(d), path, severity, message);
    });

    it('accepts every appliqué role on a stitch op, and a stitch op without one', () => {
        for (const role of ['placement', 'tackdown', 'cover']) {
            const d = design();
            d.objects[6].stitches.ops[2].applique = role;
            expect(validateDesignDocument(d).filter((i) => i.path.endsWith('/applique'))).toEqual([]);
        }
        expect(validateDesignDocument(design()).filter((i) => i.path.endsWith('/applique'))).toEqual([]);
    });

    it('reports only warnings for things a reader skips', () => {
        const d = design();
        d.objects.push({ id: 'n', type: 'chenille', loops: 3 });
        d.objects[2].fillRule = 'winding';
        d.objects[6].stitches.ops.push({ op: 'laser' });
        const issues = validateDesignDocument(d);
        expect(issues.length).toBeGreaterThan(0);
        expect(hasErrors(issues)).toBe(false);
    });

    it('treats null as absent for optional members', () => {
        const d = design();
        d.hoop = null;
        d.objects[0].name = null;
        expect(validateDesignDocument(d)).toEqual([]);
    });

    it('rejects a document that is not an object', () => {
        expectIssue(validateDesignDocument([]), '', 'error', /JSON object/);
    });
});

const fontCases: Case[] = [
    ['stitch font with object glyphs', (f) => (f.kind = 'stitch'), '/glyphs/0/objects', 'error', /kind "stitch"/],
    ['object font with stitch glyphs', (f) => (f.kind = 'object'), '/glyphs/0/stitches', 'error', /kind "object"/],
    ['unknown kind', (f) => (f.kind = 'vector'), '/kind', 'warning', /unknown kind/],
    ['stitchSizes missing', (f) => delete f.stitchSizes, '/stitchSizes', 'error', /required for a hybrid font/],
    ['undefined stitch size', (f) => (f.glyphs[0].stitches[0].size = 'XL'), '/glyphs/0/stitches/0/size', 'error', /"XL" is not defined/],
    ['duplicate stitch set size', (f) => f.glyphs[0].stitches.push(structuredClone(f.glyphs[0].stitches[0])), '/glyphs/0/stitches/1/size', 'error', /already has/],
    ['inverted scaleRange', (f) => (f.stitchSizes[0].scaleRange = [1.2, 0.8]), '/stitchSizes/0/scaleRange', 'error', /greater than max/],
    ['scaleRange without 1', (f) => (f.stitchSizes[0].scaleRange = [1.1, 1.3]), '/stitchSizes/0/scaleRange', 'warning', /include 1/],
    ['duplicate stitch size id', (f) => f.stitchSizes.push({ id: '1in', height: 300 }), '/stitchSizes/1/id', 'error', /duplicate stitch size id/],
    ['missing stitch set for a size', (f) => f.stitchSizes.push({ id: '2in', height: 508 }), '/glyphs/0/stitches', 'warning', /missing "2in"/],
    ['code point in two glyphs', (f) => f.glyphs[1].unicode.push(73), '/glyphs/1/unicode/1', 'error', /U\+0049 is also mapped by the glyph at \/glyphs\/0/],
    ['surrogate code point', (f) => (f.glyphs[0].unicode = [0xd800]), '/glyphs/0/unicode/0', 'error', /scalar values/],
    ['unicode missing', (f) => delete f.glyphs[0].unicode, '/glyphs/0/unicode', 'error', /required/],
    ['form of a missing glyph', (f) => (f.glyphs[3].form.of = 'Q'), '/glyphs/3/form/of', 'error', /"Q", which does not exist/],
    ['form without kind', (f) => delete f.glyphs[3].form.kind, '/glyphs/3/form/kind', 'error', /required/],
    ['kerning a missing glyph', (f) => (f.kerning.pairs[0] = ['L', 'Z', -30]), '/kerning/pairs/0/1', 'error', /"Z", which does not exist/],
    ['malformed kerning pair', (f) => (f.kerning.pairs[0] = ['L', 'T']), '/kerning/pairs/0', 'error', /\[leftGlyphId, rightGlyphId, value\]/],
    ['no colour layers', (f) => (f.threads = []), '/threads', 'error', /at least one colour layer/],
    ['glyph object on an undefined layer', (f) => (f.glyphs[0].objects[0].thread = 'L2'), '/glyphs/0/objects/0/thread', 'error', /colour layer "L2" is not defined/],
    ['stitch set colour op on an undefined layer', (f) => (f.glyphs[0].stitches[0].program.ops[0].thread = 'L9'), '/glyphs/0/stitches/0/program/ops/0/thread', 'error', /colour layer "L9"/],
    ['duplicate glyph id', (f) => (f.glyphs[1].id = 'I'), '/glyphs/1/id', 'error', /duplicate glyph id "I"/],
    ['duplicate object id within a glyph', (f) => (f.glyphs[1].objects[1].id = 'stem'), '/glyphs/1/objects/1/id', 'error', /duplicate object id "stem"/],
    ['object glyph without advance', (f) => delete f.glyphs[3].advance, '/glyphs/3/advance', 'error', /required/],
    ['stitch set without program', (f) => delete f.glyphs[0].stitches[0].program, '/glyphs/0/stitches/0/program', 'error', /required/],
    ['stitch set without advance', (f) => delete f.glyphs[0].stitches[0].advance, '/glyphs/0/stitches/0/advance', 'error', /required/],
    ['referenceHeight missing', (f) => delete f.metrics.referenceHeight, '/metrics/referenceHeight', 'error', /required/],
    ['negative descender', (f) => (f.metrics.descender = -50), '/metrics/descender', 'error', /must not be negative/],
    ['family missing', (f) => delete f.family, '/family', 'error', /required/],
    ['unsorted size overrides', (f) => f.sizeOverrides.push({ maxSize: 100, defaults: {} }), '/sizeOverrides/1/maxSize', 'warning', /sorted/],
    ['size override without defaults', (f) => delete f.sizeOverrides[0].defaults, '/sizeOverrides/0/defaults', 'error', /required/],
    ['stitch glyph program with sourceDigest', (f) => (f.glyphs[0].stitches[0].program.sourceDigest = `sha256:${'c'.repeat(64)}`), '/glyphs/0/stitches/0/program/sourceDigest', 'warning', /not a cache/],
    ['join run without stitch length', (f) => (f.joins = { type: 'run' }), '/joins', 'warning', /stitchLength/],
];

describe('validateFontDocument', () => {
    it.each(fontCases)('%s', (_name, mutate, path, severity, message) => {
        const f = font();
        mutate(f);
        expectIssue(validateFontDocument(f), path, severity, message);
    });

    it('lets a font with lettering (SPEC §9.9) leave its portable form out, and only then', () => {
        const f = font();
        delete f.stitchSizes;
        for (const g of f.glyphs) {
            delete g.objects;
            delete g.stitches;
            g.design = 0;
        }
        f.kind = 'stitch';
        f.lettering = { model: 'bx', designs: [{ objects: [{ type: 'stitches' }] }], geometryPart: 'geometry/points.bin' };
        expect(validateFontDocument(f).filter((i) => i.severity === 'error')).toEqual([]);
        delete f.lettering;
        expectIssue(validateFontDocument(f), '/stitchSizes', 'error', /required for a stitch font/);
    });

    it('allows the same object id in different glyphs', () => {
        const f = font();
        expect(f.glyphs[0].objects[0].id).toBe(f.glyphs[1].objects[0].id);
        expect(validateFontDocument(f)).toEqual([]);
    });
});

describe('validateManifest', () => {
    const manifest = (): Loose =>
        createDesignPackage(exampleDesign(), {
            ...FIXED_DATES,
            parts: [{ path: 'extensions/example.x/a.json', mediaType: 'application/json', role: 'extension', data: new Uint8Array(0) }],
        }).manifest as unknown as Loose;
    const cases: Case[] = [
        ['document for another type', (m) => (m.type = 'font'), '/document', 'error', /must be "font\.json"/],
        ['unknown type', (m) => (m.type = 'pattern'), '/type', 'error', /"design" or "font"/],
        ['major version 1', (m) => (m.oef = '1.0'), '/oef', 'error', /not a version this validator implements/],
        ['other minor', (m) => (m.oef = '0.2'), '/oef', 'warning', /not 0\.1/],
        ['malformed version', (m) => (m.oef = 'v0.1'), '/oef', 'error', /<major>.<minor>/],
        ['generator missing', (m) => delete m.generator, '/generator', 'error', /required/],
        ['generator without name', (m) => (m.generator = { version: '1' }), '/generator/name', 'error', /required/],
        ['extension part without namespace', (m) => delete m.parts[2].namespace, '/parts/2/namespace', 'error', /needs its namespace/],
        ['extension part outside its folder', (m) => (m.parts[2].namespace = 'example.y'), '/parts/2/path', 'error', /extensions\/example\.y\//],
        ['unsafe part path', (m) => (m.parts[2].path = '../x'), '/parts/2/path', 'error', /not a valid entry name/],
        ['listing manifest.json', (m) => (m.parts[2] = { path: 'manifest.json', mediaType: 'application/json', role: 'asset' }), '/parts/2/path', 'error', /must not be listed/],
        ['duplicate part', (m) => m.parts.push({ ...m.parts[1] }), '/parts/3/path', 'error', /listed twice/],
        ['metadata not listed', (m) => m.parts.splice(0, 1), '/parts', 'error', /must list metadata\.json/],
        ['bad date', (m) => (m.created = 'yesterday'), '/created', 'error', /RFC 3339/],
        ['modified before created', (m) => (m.modified = '2020-01-01T00:00:00Z'), '/modified', 'warning', /earlier/],
        ['unknown role', (m) => (m.parts[2].role = 'sidecar'), '/parts/2/role', 'warning', /unknown role/],
        ['required extension', (m) => (m.extensionsRequired = ['example.z']), '/extensionsRequired/0', 'warning', /not listed in extensionsUsed/],
        ['bad namespace in extensionsUsed', (m) => (m.extensionsUsed = ['Bad NS']), '/extensionsUsed/0', 'error', /not a valid namespace/],
    ];
    it('accepts a created manifest', () => expect(validateManifest(manifest())).toEqual([]));
    it.each(cases)('%s', (_name, mutate, path, severity, message) => {
        const m = manifest();
        mutate(m);
        expectIssue(validateManifest(m), path, severity, message);
    });
});

describe('validateMetadata', () => {
    const cases: Case[] = [
        ['author without name', (m) => (m.authors = [{ role: 'designer' }]), '/authors/0/name', 'error', /required/],
        ['provenance without action', (m) => delete m.provenance[0].action, '/provenance/0/action', 'error', /required/],
        ['bad sha256', (m) => (m.provenance[0].from = { format: 'pes', sha256: 'ABC' }), '/provenance/0/from/sha256', 'error', /64 lowercase/],
        ['upper-case format', (m) => (m.provenance[0].from = { format: 'PES' }), '/provenance/0/from/format', 'warning', /lower-case/],
        ['source format missing', (m) => (m.provenance[0].from = { name: 'x.pes' }), '/provenance/0/from/format', 'error', /required/],
        ['permission not a boolean', (m) => (m.permissions.commercialUse = 'yes'), '/permissions/commercialUse', 'error', /true or false/],
        ['keyword not a string', (m) => (m.keywords = [1]), '/keywords/0', 'error', /strings/],
        ['licence without spdx or name', (m) => (m.license = { url: 'https://example.com/l' }), '/license', 'warning', /spdx, or a name/],
        ['bad provenance date', (m) => (m.provenance[0].date = '04/11/2026'), '/provenance/0/date', 'error', /RFC 3339/],
    ];
    it('accepts an empty object and null permissions', () => {
        expect(validateMetadata({})).toEqual([]);
        expect(validateMetadata({ permissions: { commercialUse: null, conversion: null } })).toEqual([]);
    });
    it.each(cases)('%s', (_name, mutate, path, severity, message) => {
        const m = exampleDesignMetadata() as unknown as Loose;
        mutate(m);
        expectIssue(validateMetadata(m), path, severity, message);
    });
});

describe('validatePackage', () => {
    const pkg = () =>
        createDesignPackage(exampleDesign(), {
            ...FIXED_DATES,
            parts: [
                { path: 'thumbnail.png', mediaType: 'image/png', role: 'thumbnail', data: Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a) },
                { path: 'extensions/example.x/a.json', mediaType: 'application/json', role: 'extension', namespace: 'example.x', data: new Uint8Array(0) },
            ],
        });

    it('accepts a created package', () => expect(validatePackage(pkg())).toEqual([]));

    it('labels issues with the part they come from', () => {
        const p = pkg();
        p.document.objects[0]!.thread = 'nope';
        (p.metadata as Loose).keywords = [3];
        const issues = validatePackage(p);
        expect(issues).toContainEqual(expect.objectContaining({ part: 'design.json', path: '/objects/0/thread', severity: 'error' }));
        expect(issues).toContainEqual(expect.objectContaining({ part: 'metadata.json', path: '/keywords/0', severity: 'error' }));
    });

    it('cross-checks the manifest against the parts and namespaces', () => {
        const p = pkg();
        p.parts.push({ path: 'assets/new.bin', mediaType: 'application/octet-stream', role: 'asset', data: new Uint8Array(1) });
        p.parts[0]!.data = new Uint8Array(4);
        p.manifest.extensionsUsed = ['example.viewer'];
        (p.manifest.parts as Loose[]).push({ path: 'assets/gone.bin', mediaType: 'application/octet-stream', role: 'asset' });
        const issues = validatePackage(p);
        expect(issues).toContainEqual(expect.objectContaining({ part: 'manifest.json', path: '/parts', severity: 'error', message: expect.stringMatching(/does not list "assets\/new\.bin"/) }));
        expect(issues).toContainEqual(expect.objectContaining({ part: 'manifest.json', path: '/parts/4/path', severity: 'error' }));
        expect(issues).toContainEqual(expect.objectContaining({ part: 'manifest.json', path: '/extensionsUsed', severity: 'warning', message: expect.stringMatching(/"example\.x"/) }));
        expect(issues).toContainEqual(expect.objectContaining({ part: 'parts', path: '/0/data', severity: 'warning', message: 'thumbnail.png is not a PNG' }));
    });

    it('checks part paths, roles and the package type', () => {
        const p = pkg();
        p.parts[1]!.path = 'extensions/other/a.json';
        p.parts.push({ path: 'design.json', mediaType: 'application/json', role: 'asset', data: new Uint8Array(0) });
        p.manifest.type = 'font';
        const issues = validatePackage(p);
        expect(issues).toContainEqual(expect.objectContaining({ part: 'parts', path: '/1/path', severity: 'error', message: expect.stringMatching(/extensions\/example\.x\//) }));
        expect(issues).toContainEqual(expect.objectContaining({ part: 'parts', path: '/2/path', severity: 'error', message: expect.stringMatching(/reserved/) }));
        expect(issues).toContainEqual(expect.objectContaining({ part: 'manifest.json', path: '/type', severity: 'error' }));
        expect(validatePackage({ ...p, type: 'pattern' } as never)[0]!.message).toMatch(/"design" or "font"/);
    });
});

describe('packed programs (SPEC.md §5.5)', () => {
    /** A package as it is in the file: packed documents, the stitches part listed and present. */
    function rawPackage(pkg: OefPackage): OefPackage {
        const entries = entriesOf(writeOefPackage(pkg));
        const manifest = json(entries.get('manifest.json')!);
        const parts = (manifest.parts as Loose[])
            .filter((p) => p.path !== 'metadata.json' && p.path !== manifest.document)
            .map((p) => ({ ...p, data: entries.get(p.path)! }));
        return { type: pkg.type, manifest, metadata: json(entries.get('metadata.json')!), document: json(entries.get(manifest.document)!), parts } as OefPackage;
    }

    it('accepts documents and packages in their packed form, without false stale warnings', () => {
        for (const pkg of [packedTestDesignPackage(), packedTestFontPackage()]) {
            const raw = rawPackage(pkg);
            const issues = validatePackage(raw);
            expect(issues.filter((i) => i.severity === 'error')).toEqual([]);
            expect(issues.filter((i) => /stale/.test(i.message))).toEqual([]);
            expect(validatePackage(pkg).filter((i) => i.severity === 'error')).toEqual([]);
        }
    });

    it('reports packed references a reader would refuse', () => {
        const raw = rawPackage(packedTestFontPackage()) as Loose;
        const program = raw.document.glyphs[0].stitches[0].program;
        const p = '/glyphs/0/stitches/0/program';
        const check = (edit: (r: Loose) => void, path: string, message: RegExp): void => {
            const copy = { ...raw, document: structuredClone(raw.document), parts: raw.parts.map((x: Loose) => ({ ...x })) };
            edit(copy);
            const issue = validatePackage(copy as OefPackage).find((i) => i.severity === 'error' && i.part === 'font.json' && i.path === path);
            expect(issue, `${path}: ${JSON.stringify(validatePackage(copy as OefPackage))}`).toBeDefined();
            expect(issue!.message).toMatch(message);
        };
        check((r) => (r.document.glyphs[0].stitches[0].program.packed.part = 'none.bin'), `${p}/packed/part`, /not a part of the package/);
        check((r) => (r.parts[0].role = 'asset'), `${p}/packed/part`, /role "asset"/);
        check((r) => (r.document.glyphs[0].stitches[0].program.packed.offset = 1e6), `${p}/packed`, /outside "stitches.bin"/);
        check((r) => (r.document.glyphs[0].stitches[0].program.packed.length -= 1), `${p}/packed`, /malformed: .*runs past the end/);
        check((r) => (r.document.glyphs[0].stitches[0].program.ops = []), p, /ops or packed, not both/);
        check((r) => (r.document.glyphs[0].stitches[0].program.packed.length = -1), `${p}/packed/length`, /at least 0/);
        check((r) => delete r.document.glyphs[0].stitches[0].program.packed.part, `${p}/packed/part`, /required/);
        expect(program.packed.part).toBe('stitches.bin');
    });

    it('knows the stitches role, and expects its media type', () => {
        const m = { oef: '0.1', type: 'font', document: 'font.json', generator: { name: 'x' }, parts: [
            { path: 'metadata.json', mediaType: 'application/json', role: 'metadata' },
            { path: 'font.json', mediaType: 'application/json', role: 'document' },
            { path: 'stitches.bin', mediaType: 'application/octet-stream', role: 'stitches' },
        ] };
        expect(validateManifest(m)).toEqual([]);
        m.parts[2]!.mediaType = 'application/x-stitches';
        expectIssue(validateManifest(m), '/parts/2/mediaType', 'warning', /application\/octet-stream/);
    });
});
