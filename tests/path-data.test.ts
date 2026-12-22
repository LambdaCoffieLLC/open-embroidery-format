import { describe, expect, it } from 'vitest';

import {
    OefPathError,
    formatPathData,
    isStrictPathData,
    normalizeSvgPathData,
    parsePathData,
    parseSvgPathData,
    type OefPathCommand,
} from '../src/index.js';

describe('parsePathData (strict subset, SPEC.md §4.4)', () => {
    it('parses the spec example', () => {
        expect(parsePathData('M 0 0 L 100 0 C 120 0 140 20 140 40 L 0 40 Z')).toEqual([
            { type: 'M', x: 0, y: 0 },
            { type: 'L', x: 100, y: 0 },
            { type: 'C', x1: 120, y1: 0, x2: 140, y2: 20, x: 140, y: 40 },
            { type: 'L', x: 0, y: 40 },
            { type: 'Z' },
        ]);
    });

    it('accepts commas, runs of separators, JSON exponents, Q, several subpaths and surrounding spaces', () => {
        expect(parsePathData('  M -1.5,2e3 , L 1E-7 -0 Q 1 2 3 4 Z M 5 5  ')).toEqual([
            { type: 'M', x: -1.5, y: 2000 },
            { type: 'L', x: 1e-7, y: -0 },
            { type: 'Q', x1: 1, y1: 2, x: 3, y: 4 },
            { type: 'Z' },
            { type: 'M', x: 5, y: 5 },
        ]);
        expect(parsePathData('M 0 0 M 1 1')).toHaveLength(2);
        expect(parsePathData('M 0 0 L 1 1 Z M 0 0 L 2 2 Z')).toHaveLength(6);
        expect(parsePathData('M 1e+2 -3.25E-1')).toEqual([{ type: 'M', x: 100, y: -0.325 }]);
    });

    const invalid: [string, RegExp][] = [
        ['', /empty/],
        ['   ', /empty/],
        ['L 0 0', /must start with "M"/],
        ['M 0 0 L 1 1 2 2', /implicitly/],
        ['m 0 0', /not in the OEF subset/],
        ['M 0 0 H 10', /not in the OEF subset/],
        ['M 0 0 A 1 1 0 0 1 5 5', /not in the OEF subset/],
        ['M 0 0 S 1 1 2 2', /not in the OEF subset/],
        ['M +1 0', /JSON syntax/],
        ['M .5 0', /JSON syntax/],
        ['M 5. 0', /JSON syntax/],
        ['M 01 0', /JSON syntax/],
        ['M 1e999 0', /finite/],
        ['M NaN 0', /JSON syntax/],
        ['M 0 0 L 1', /ends in the middle of a "L"/],
        ['M 0 0 Z L 1 1', /follows "Z"/],
        ['M 0 0 Z Z', /follows "Z"/],
        ['M0 0', /not a command letter/],
        ['M\t0 0', /not a command letter/],
        [', M 0 0', /comma/],
        ['M 0 0,', /comma/],
        ['M 0 0 X 1 1', /not a command letter/],
    ];
    it.each(invalid)('rejects %j', (d, message) => {
        expect(() => parsePathData(d)).toThrow(OefPathError);
        expect(() => parsePathData(d)).toThrow(message);
        expect(isStrictPathData(d)).toBe(false);
    });

    it('rejects non-strings', () => {
        expect(() => parsePathData(42 as unknown as string)).toThrow(OefPathError);
        expect(isStrictPathData(null)).toBe(false);
    });
});

describe('formatPathData', () => {
    it('writes the shortest round-trip numbers', () => {
        const cmds: OefPathCommand[] = [
            { type: 'M', x: -0, y: 0.1 + 0.2 },
            { type: 'L', x: 1e21, y: 1e-7 },
            { type: 'Q', x1: 1.5, y1: -2, x: 100, y: 3 },
            { type: 'C', x1: 1, y1: 2, x2: 3, y2: 4, x: 5, y: 6 },
            { type: 'Z' },
        ];
        const d = formatPathData(cmds);
        expect(d).toBe('M 0 0.30000000000000004 L 1e+21 1e-7 Q 1.5 -2 100 3 C 1 2 3 4 5 6 Z');
        expect(parsePathData(d)).toEqual(cmds.map((c) => (c.type === 'M' ? { ...c, x: 0 } : c)));
    });

    it('rounds to a precision when asked', () => {
        expect(formatPathData([{ type: 'M', x: 1.23456, y: -0.0004 }], { precision: 2 })).toBe('M 1.23 0');
    });

    it('refuses non-finite numbers and unknown commands', () => {
        expect(() => formatPathData([{ type: 'M', x: NaN, y: 0 }])).toThrow(OefPathError);
        expect(() => formatPathData([{ type: 'H' } as unknown as OefPathCommand])).toThrow(/unknown path command/);
    });
});

/** Points along each cubic, for checking arc approximations. */
function cubicSamples(cmds: OefPathCommand[]): [number, number][] {
    const pts: [number, number][] = [];
    let x0 = 0;
    let y0 = 0;
    for (const c of cmds) {
        if (c.type === 'M' || c.type === 'L') {
            x0 = c.x;
            y0 = c.y;
        } else if (c.type === 'C') {
            for (let i = 0; i <= 10; i++) {
                const t = i / 10;
                const u = 1 - t;
                pts.push([
                    u * u * u * x0 + 3 * u * u * t * c.x1 + 3 * u * t * t * c.x2 + t * t * t * c.x,
                    u * u * u * y0 + 3 * u * u * t * c.y1 + 3 * u * t * t * c.y2 + t * t * t * c.y,
                ]);
            }
            x0 = c.x;
            y0 = c.y;
        }
    }
    return pts;
}

describe('normalizeSvgPathData', () => {
    it('makes relative commands absolute', () => {
        expect(normalizeSvgPathData('m 10 10 l 10 0 l 0 10 z')).toBe('M 10 10 L 20 10 L 20 20 Z');
        expect(normalizeSvgPathData('M 10 10 c 0 5 5 5 5 0 q 5 -5 10 0')).toBe('M 10 10 C 10 15 15 15 15 10 Q 20 5 25 10');
    });

    it('turns H and V into L', () => {
        expect(normalizeSvgPathData('M 0 0 H 10 V 10 h -5 v -5')).toBe('M 0 0 L 10 0 L 10 10 L 5 10 L 5 5');
    });

    it('expands implicit repeats, including after a moveto', () => {
        expect(normalizeSvgPathData('M 0 0 10 0 10 10')).toBe('M 0 0 L 10 0 L 10 10');
        expect(normalizeSvgPathData('m 1 1 2 2 3 3')).toBe('M 1 1 L 3 3 L 6 6');
        expect(normalizeSvgPathData('M 0 0 L 1 1 2 2 C 1 1 2 2 3 3 4 4 5 5 6 6')).toBe('M 0 0 L 1 1 L 2 2 C 1 1 2 2 3 3 C 4 4 5 5 6 6');
    });

    it('reflects control points for S and T', () => {
        expect(normalizeSvgPathData('M 0 0 C 0 10 10 10 10 0 S 20 -10 20 0')).toBe('M 0 0 C 0 10 10 10 10 0 C 10 -10 20 -10 20 0');
        expect(normalizeSvgPathData('M 0 0 S 5 5 10 0')).toBe('M 0 0 C 0 0 5 5 10 0');
        expect(normalizeSvgPathData('M 0 0 Q 5 10 10 0 T 20 0 T 30 0')).toBe('M 0 0 Q 5 10 10 0 Q 15 -10 20 0 Q 25 10 30 0');
        expect(normalizeSvgPathData('M 0 0 L 5 5 T 10 0')).toBe('M 0 0 L 5 5 Q 5 5 10 0');
        expect(normalizeSvgPathData('M 0 0 Q 5 10 10 0 L 20 0 T 30 0')).toBe('M 0 0 Q 5 10 10 0 L 20 0 Q 20 0 30 0');
    });

    it('starts a new subpath with M when drawing continues after Z', () => {
        expect(normalizeSvgPathData('M 0 0 l 10 0 l 0 10 z l 5 5')).toBe('M 0 0 L 10 0 L 10 10 Z M 0 0 L 5 5');
        expect(normalizeSvgPathData('M 0 0 L 1 0 Z Z')).toBe('M 0 0 L 1 0 Z');
        expect(normalizeSvgPathData('M 0 0 L 1 0 z m 5 5 l 1 0')).toBe('M 0 0 L 1 0 Z M 5 5 L 6 5');
    });

    it('reads compact SVG number syntax', () => {
        expect(normalizeSvgPathData('M0-5L.5.5l-1e1+2E0')).toBe('M 0 -5 L 0.5 0.5 L -9.5 2.5');
        expect(normalizeSvgPathData('M\t0,0\nL 3.\r\n4')).toBe('M 0 0 L 3 4');
    });

    it('converts arcs to cubics that follow the ellipse and end exactly at the endpoint', () => {
        const cmds = parseSvgPathData('M 0 0 A 10 10 0 0 1 20 0');
        expect(cmds.filter((c) => c.type === 'C')).toHaveLength(2);
        const last = cmds[cmds.length - 1] as Extract<OefPathCommand, { type: 'C' }>;
        expect([last.x, last.y]).toEqual([20, 0]);
        const mid = cmds[1] as Extract<OefPathCommand, { type: 'C' }>;
        expect(mid.x).toBeCloseTo(10, 9);
        expect(mid.y).toBeCloseTo(-10, 9); // sweep 1 goes through negative y (clockwise on screen)
        for (const [x, y] of cubicSamples(cmds)) expect(Math.abs(Math.hypot(x - 10, y) - 10)).toBeLessThan(0.01);

        const ccw = parseSvgPathData('M 0 0 A 10 10 0 0 0 20 0');
        expect((ccw[1] as Extract<OefPathCommand, { type: 'C' }>).y).toBeCloseTo(10, 9);
    });

    it('handles large-arc, rotation, compact flags, scaled-up radii and degenerate arcs', () => {
        const large = parseSvgPathData('M 0 0 A 10 10 0 1 1 10 10');
        expect(large.filter((c) => c.type === 'C')).toHaveLength(3); // 270°
        for (const [x, y] of cubicSamples(large)) expect(Math.abs(Math.hypot(x - 10, y) - 10)).toBeLessThan(0.01);

        // Flags written without separators: rx ry rot large sweep x y = 10 10 0 0 0 20 0.
        expect(normalizeSvgPathData('M 0 0 a10 10 0 0020 0')).toBe(normalizeSvgPathData('M 0 0 A 10 10 0 0 0 20 0'));

        // Radii too small for the endpoints are scaled up: a semicircle of radius 10.
        const scaled = parseSvgPathData('M 0 0 A 1 1 0 0 1 20 0');
        expect((scaled[1] as Extract<OefPathCommand, { type: 'C' }>).y).toBeCloseTo(-10, 9);

        // A rotated ellipse: rx 20, ry 10, rotated 90°, from (0,0) to (0,40) is a half ellipse of half-height 20.
        const rotated = parseSvgPathData('M 0 0 A 20 10 90 0 1 0 40');
        for (const [x, y] of cubicSamples(rotated)) {
            const ex = x / 10;
            const ey = (y - 20) / 20;
            expect(Math.abs(Math.hypot(ex, ey) - 1)).toBeLessThan(0.01);
        }

        expect(normalizeSvgPathData('M 0 0 A 0 10 0 0 1 20 0')).toBe('M 0 0 L 20 0');
        expect(normalizeSvgPathData('M 5 5 A 10 10 0 0 1 5 5 L 6 6')).toBe('M 5 5 L 6 6');
    });

    it('always produces strict path data', () => {
        for (const d of ['M 0 0 A 7 3 30 1 0 15 -4 z m 2 2 h 4 v 4 h -4 z', 'm1,1s2,2,3,3t4,4a1,1,0,1,1,2,2', 'M0 0H1V1H0Z']) {
            expect(isStrictPathData(normalizeSvgPathData(d)), d).toBe(true);
        }
    });

    it('applies a precision', () => {
        expect(normalizeSvgPathData('M 0 0 A 10 10 0 0 1 20 0', { precision: 2 })).toMatch(/^M 0 0 C [\d. -]+ C [\d. -]+$/);
        expect(normalizeSvgPathData('M 0 0 A 10 10 0 0 1 20 0', { precision: 2 })).not.toMatch(/\.\d{3}/);
    });

    it('rejects malformed SVG path data', () => {
        for (const d of ['', 'L 0 0', '10 10', 'M 0 0 L', 'M 0 0 A 1 1 0 2 1 5 5', 'M 0 0 Z 5', 'M 0 0 L x 1', 'M 0 0 L 1e999 0']) {
            expect(() => parseSvgPathData(d), d).toThrow(OefPathError);
        }
    });
});
