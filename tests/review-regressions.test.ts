/** Defects found in the 2026-11-04 review, pinned. */
import { describe, expect, it } from 'vitest';
import {
    createDesignPackage,
    readOefPackage,
    validateDesignDocument,
    writeOefPackage,
    writeZip,
    type OefDesignDocument,
} from '../src/index.js';

const doc = (): OefDesignDocument => ({
    unitsPerMm: 10,
    threads: [{ id: 't1', color: '#112233' }],
    objects: [],
});

describe('review regressions', () => {
    it('writes at most 65,534 entries, the most the reader accepts (SPEC §2.1)', () => {
        const entries = Array.from({ length: 65535 }, (_, i) => ({ name: `e${i}`, data: new Uint8Array(0) }));
        expect(() => writeZip(entries as never)).toThrow(/at most 65534/);
    });

    it("rewrites a design that holds an unknown part named font.json (only a package's own entries are reserved)", () => {
        const pkg = createDesignPackage(doc(), {
            created: null,
            parts: [{ path: 'font.json', mediaType: 'application/json', role: 'asset', data: new Uint8Array([123, 125]) }],
        });
        const again = readOefPackage(writeOefPackage(readOefPackage(writeOefPackage(pkg))));
        expect(again.parts.map((p) => p.path)).toEqual(['font.json']);
    });

    it('keeps an unknown manifest member named __proto__ as an own member', () => {
        const pkg = createDesignPackage(doc(), { created: null });
        Object.defineProperty(pkg.manifest, '__proto__', { value: { x: 1 }, enumerable: true, writable: true, configurable: true });
        const back = readOefPackage(writeOefPackage(pkg));
        expect(Object.prototype.hasOwnProperty.call(back.manifest, '__proto__')).toBe(true);
        expect((back.manifest as unknown as Record<string, unknown>)['__proto__']).toEqual({ x: 1 });
    });

    it('flags cached stitches on an object nested in a group (SPEC §5.4)', () => {
        const d = doc();
        d.objects = [
            {
                id: 'g',
                type: 'group',
                stitches: { ops: [{ op: 'stitch', xy: [0, 0, 10, 0] }] },
                children: [
                    {
                        id: 'r',
                        type: 'run',
                        thread: 't1',
                        path: 'M 0 0 L 10 0',
                        stitches: { ops: [{ op: 'stitch', xy: [0, 0, 10, 0] }] },
                    },
                ],
            },
        ];
        const errors = validateDesignDocument(d).filter((i) => i.severity === 'error');
        expect(errors.map((e) => e.path)).toEqual(['/objects/0/children/0/stitches']);
    });
});
