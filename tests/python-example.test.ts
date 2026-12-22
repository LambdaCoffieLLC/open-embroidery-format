/**
 * The Python example in IMPLEMENTING.md (`examples/python/oef_read.py`) is
 * published as the way to read OEF from another language: it must read what
 * this library writes, packed or not, and sew a stitch-only design (§8.4) to
 * the same needle positions.
 */

import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

import {
    createDesignPackage,
    createFontPackage,
    writeOefPackage,
    writeZip,
    type OefDesignDocument,
} from '../src/index.js';
import { exampleFont, exampleFontMetadata, FIXED_DATES, packageRoot, TEST_GENERATOR } from './helpers/examples.js';
import { walk } from './helpers/packed-fixtures.js';

const SCRIPT = `${packageRoot}examples/python/oef_read.py`;
const python = spawnSync('python3', ['-c', 'import zipfile, json'], { encoding: 'utf8' }).status === 0;

function run(args: string[]): { status: number | null; stdout: string; stderr: string } {
    return spawnSync('python3', ['-I', SCRIPT, ...args], { encoding: 'utf8', maxBuffer: 1 << 26 });
}

/** A design converted from a machine file: one `stitches` object per colour block (§8.4). */
function stitchOnlyDesign(): OefDesignDocument {
    return {
        unitsPerMm: 10,
        threads: [
            { id: 't1', color: '#1F3A93' },
            { id: 't2', color: '#FFFFFF' },
        ],
        objects: [
            { id: 'b1', type: 'stitches', thread: 't1', stitches: { ops: [{ op: 'jump', xy: [0, 0] }, { op: 'stitch', xy: walk(40, 1) }, { op: 'trim' }] } },
            {
                id: 'b2',
                type: 'stitches',
                thread: 't2',
                transform: [1, 0, 0, 1, 100, 50],
                stitches: { ops: [{ op: 'color', thread: 't2' }, { op: 'stitch', xy: walk(30, 2) }] },
            },
        ],
    };
}

function expectedRows(doc: OefDesignDocument): string[] {
    const rows = ['x_mm,y_mm,op,color'];
    const colours = new Map(doc.threads.map((t) => [t.id, t.color]));
    for (const obj of doc.objects) {
        const [a, b, c, d, e, f] = (obj.transform as number[] | undefined) ?? [1, 0, 0, 1, 0, 0];
        const colour = colours.get(obj.thread as string)!;
        for (const op of (obj.stitches as { ops: { op: string; xy?: number[] }[] }).ops) {
            if (!op.xy) continue;
            for (let i = 0; i < op.xy.length; i += 2) {
                const x = op.xy[i]!;
                const y = op.xy[i + 1]!;
                const fmt = (v: number) => String(Number((v / doc.unitsPerMm).toPrecision(6)));
                rows.push(`${fmt(a * x + c * y + e)},${fmt(b * x + d * y + f)},${op.op},${colour}`);
            }
        }
    }
    return rows;
}

describe.skipIf(!python)('examples/python/oef_read.py', () => {
    const dir = mkdtempSync(join(tmpdir(), 'oef-python-example-'));
    afterAll(() => rmSync(dir, { recursive: true, force: true }));

    for (const packStitches of [true, false]) {
        it(`sews a stitch-only design to the same needle positions (${packStitches ? 'packed' : 'inline'})`, () => {
            const doc = stitchOnlyDesign();
            const pkg = createDesignPackage(structuredClone(doc), { metadata: { title: 'Blocks' }, generator: TEST_GENERATOR, ...FIXED_DATES });
            const file = join(dir, `blocks-${packStitches}.oed`);
            writeFileSync(file, writeOefPackage(pkg, { packStitches, packMinPoints: 0 }));

            const csv = run(['--csv', file]);
            expect(csv.stderr).toBe('');
            expect(csv.status).toBe(0);
            expect(csv.stdout.trim().split('\n')).toEqual(expectedRows(doc));

            const summary = run([file]);
            expect(summary.status).toBe(0);
            expect(summary.stdout).toContain('OEF 0.1 design');
            expect(summary.stdout).toContain('stitches: 70 penetrations, 2 colour changes');
        });
    }

    it('summarises a font', () => {
        const pkg = createFontPackage(exampleFont(), { metadata: exampleFontMetadata(), generator: TEST_GENERATOR, ...FIXED_DATES });
        const file = join(dir, 'sample.oef');
        writeFileSync(file, writeOefPackage(pkg));
        const r = run([file]);
        expect(r.status).toBe(0);
        expect(r.stdout).toContain('OEF 0.1 font');
        expect(r.stdout).toContain('font: OEF Sample Block, kind hybrid');
        expect(r.stdout).toContain('stitch sizes: 1in (25.4 mm)');
    });

    it('refuses a ZIP that is not an OEF package', () => {
        const file = join(dir, 'other.zip');
        writeFileSync(file, writeZip([{ name: 'readme.txt', data: new TextEncoder().encode('hello') }]));
        const r = run([file]);
        expect(r.status).toBe(1);
        expect(r.stderr).toContain('is not an OEF package');
    });
});
