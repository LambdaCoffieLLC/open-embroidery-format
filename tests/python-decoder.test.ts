/**
 * Interoperability: `helpers/oef_unpack.py` is a reader for packed programs
 * written from SPEC.md §5.5 alone, in Python with the standard library. It
 * must expand what `writeOefPackage` packs to exactly what `readOefPackage`
 * returns.
 */

import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

import { forEachStitchProgram, readOefPackage, writeOefPackage, type OefPackage } from '../src/index.js';
import { packageRoot } from './helpers/examples.js';
import { entriesOf, json, packedTestDesignPackage, packedTestFontPackage } from './helpers/packed-fixtures.js';

const SCRIPT = `${packageRoot}tests/helpers/oef_unpack.py`;
const python = spawnSync('python3', ['-c', 'import zipfile, json'], { encoding: 'utf8' }).status === 0;

function runPython(args: string[]): string {
    const r = spawnSync('python3', ['-I', SCRIPT, ...args], { encoding: 'utf8', maxBuffer: 1 << 28 });
    if (r.status !== 0) throw new Error(`oef_unpack.py failed (${r.status}): ${r.stderr}`);
    return r.stdout;
}

/** The counts oef_unpack.py prints, computed with this library. */
function counts(bytes: Uint8Array, pkg: OefPackage): Record<string, unknown> {
    const raw = json(entriesOf(bytes).get(pkg.manifest.document)!);
    let packed = 0;
    let programs = 0;
    forEachStitchProgram(pkg.type, raw, (p) => {
        programs++;
        if (p.packed) packed++;
    });
    const ops: Record<string, number> = {};
    let points = 0;
    forEachStitchProgram(pkg.type, pkg.document, (p) => {
        for (const op of p.ops as { op: string; xy?: number[] }[]) {
            ops[op.op] = (ops[op.op] ?? 0) + 1;
            if (Array.isArray(op.xy)) points += op.xy.length >> 1;
        }
    });
    return { programs, packed, inline: programs - packed, ops, points };
}

describe.skipIf(!python)('a Python reader written from SPEC.md §5.5', () => {
    const dir = mkdtempSync(join(tmpdir(), 'oef-python-'));
    afterAll(() => rmSync(dir, { recursive: true, force: true }));

    const cases: [string, () => OefPackage, Parameters<typeof writeOefPackage>[1]][] = [
        ['a font, default packing', packedTestFontPackage, {}],
        ['a font, packing everything it can', packedTestFontPackage, { packMinPoints: 0 }],
        ['a design, default packing', packedTestDesignPackage, {}],
        ['a design, stored entries', packedTestDesignPackage, { compression: 'store' }],
        ['a design, deflate level 1', packedTestDesignPackage, { deflateLevel: 1 }],
    ];
    cases.forEach(([name, make, options], i) => {
        it(`expands ${name} to what readOefPackage returns`, () => {
            const bytes = writeOefPackage(make(), options);
            const file = join(dir, `case-${i}.${make().type === 'font' ? 'oef' : 'oed'}`);
            writeFileSync(file, bytes);
            const pkg = readOefPackage(bytes);

            const stats = JSON.parse(runPython([file])) as Record<string, unknown>;
            expect(stats).toEqual({ file, ...counts(bytes, pkg) });
            expect(stats.packed).toBeGreaterThan(0);

            const document: unknown = JSON.parse(runPython(['--json', file]));
            expect(document).toEqual(pkg.document);
        });
    });
});
