/**
 * Path data (SPEC.md §4.4): the strict subset OEF files carry, and a
 * converter from any SVG path data into it.
 *
 * The subset is absolute `M`, `L`, `C`, `Q` and `Z`, every segment with its
 * own command letter, tokens separated by spaces or commas, numbers in JSON
 * syntax, and every subpath starting with `M` (so `Z` is followed by `M` or
 * the end of the path).
 */

import { oefCore } from './backend.js';
import { isWellFormed } from './jcs.js';
import { modelCore } from './packed.js';
import type { PathData } from './types.js';

export type OefPathCommand =
    | { type: 'M'; x: number; y: number }
    | { type: 'L'; x: number; y: number }
    | { type: 'C'; x1: number; y1: number; x2: number; y2: number; x: number; y: number }
    | { type: 'Q'; x1: number; y1: number; x: number; y: number }
    | { type: 'Z' };

/** Raised for path data that cannot be parsed. `position` is a token index (strict) or character offset (SVG). */
export class OefPathError extends Error {
    constructor(message: string, readonly position: number) {
        super(message);
        this.name = 'OefPathError';
    }
}

// ── A native implementation (backend.ts) ─────────────────────────────

/**
 * Ask the native implementation a host installed to run `op`. `null` means
 * "run the TypeScript": none is installed, or it declined. An error it
 * reports is the `OefPathError` the TypeScript throws.
 */
function corePath(op: string, args: unknown, blobs?: Uint8Array[]): { value: unknown; blobs: Uint8Array[] } | null {
    const result = oefCore(op, args, blobs);
    if (!result) return null;
    const json = result.json as { declined?: unknown; error?: { message?: unknown; position?: unknown }; value?: unknown } | null;
    if (json === null || typeof json !== 'object' || json.declined !== undefined) return null;
    if (json.error) throw new OefPathError(String(json.error.message), Number(json.error.position));
    return { value: json.value, blobs: result.blobs };
}

/**
 * @internal Commands as a native implementation gives them: their letters,
 * and their numbers as little-endian doubles (JSON has no `-0`).
 */
export function pathCommandsFromCore(letters: string, numbers: Uint8Array): OefPathCommand[] {
    const view = new DataView(numbers.buffer, numbers.byteOffset, numbers.byteLength);
    let at = 0;
    const n = (): number => {
        const v = view.getFloat64(at, true);
        at += 8;
        return v;
    };
    const out: OefPathCommand[] = new Array<OefPathCommand>(letters.length);
    for (let i = 0; i < letters.length; i++) {
        switch (letters[i]) {
            case 'M':
                out[i] = { type: 'M', x: n(), y: n() };
                break;
            case 'L':
                out[i] = { type: 'L', x: n(), y: n() };
                break;
            case 'C':
                out[i] = { type: 'C', x1: n(), y1: n(), x2: n(), y2: n(), x: n(), y: n() };
                break;
            case 'Q':
                out[i] = { type: 'Q', x1: n(), y1: n(), x: n(), y: n() };
                break;
            default:
                out[i] = { type: 'Z' };
        }
    }
    return out;
}

/**
 * @internal Commands as a native implementation takes them (see
 * `pathCommandsFromCore`), or `null` when one is not a command of the subset
 * with numbers for coordinates (the TypeScript then says what is wrong).
 */
export function pathCommandsForCore(commands: readonly OefPathCommand[]): { types: string; numbers: Uint8Array } | null {
    if (!Array.isArray(commands)) return null;
    let types = '';
    const values: number[] = [];
    for (let i = 0; i < commands.length; i++) {
        const c = commands[i] as Record<string, unknown> | null | undefined;
        if (c === null || typeof c !== 'object') return null;
        const type = c.type;
        let keys: readonly string[];
        if (type === 'M' || type === 'L') keys = XY;
        else if (type === 'C') keys = CUBIC;
        else if (type === 'Q') keys = QUADRATIC;
        else if (type === 'Z') keys = NONE;
        else return null;
        for (const key of keys) {
            const v = c[key];
            if (typeof v !== 'number') return null;
            values.push(v);
        }
        types += type;
    }
    const numbers = new Uint8Array(values.length * 8);
    const view = new DataView(numbers.buffer);
    for (let i = 0; i < values.length; i++) view.setFloat64(i * 8, values[i]!, true);
    return { types, numbers };
}

const XY = ['x', 'y'] as const;
const CUBIC = ['x1', 'y1', 'x2', 'y2', 'x', 'y'] as const;
const QUADRATIC = ['x1', 'y1', 'x', 'y'] as const;
const NONE = [] as const;

/**
 * `options.precision` as a native implementation takes it: `null` for none,
 * a whole number of places from 0 to 100, or `undefined` when the options
 * are not what the types say (`toFixed` then says what it makes of them).
 */
function corePrecision(options: FormatPathOptions): number | null | undefined {
    if (options === null || typeof options !== 'object') return undefined;
    const precision: unknown = options.precision;
    if (precision === undefined) return null;
    return typeof precision === 'number' && Number.isInteger(precision) && precision >= 0 && precision <= 100 ? precision : undefined;
}

/**
 * Whether a native implementation gives the TypeScript's answer for SVG path
 * data: a string it can be given whole, without an arc. The control points of
 * an arc come from `Math.sin`, `Math.cos`, `Math.tan` and `Math.atan2`, whose
 * last bit differs between JavaScript engines (and between V8's own builds),
 * and a number is written to its last bit: arcs are worked out here, by the
 * engine the caller is running in.
 */
function coreTakesSvgPath(d: unknown, op: string): d is string {
    return typeof d === 'string' && modelCore(op) && !/[Aa]/.test(d) && isWellFormed(d);
}

/** Whether a native implementation can be given strict path data for `op`: there is one that wants it, and the text has no unpaired surrogate. */
function coreTakesPath(d: unknown, op: string): d is string {
    return typeof d === 'string' && modelCore(op) && isWellFormed(d);
}

const ARG_COUNT = { M: 2, L: 2, C: 6, Q: 4, Z: 0 } as const;
const JSON_NUMBER = /^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?$/;
const SEPARATOR = /[ ,]+/;

// ── Strict subset ────────────────────────────────────────────────────

/**
 * Parse path data in the strict OEF subset. Throws `OefPathError` on
 * anything outside it, naming the offending token.
 */
export function parsePathData(d: PathData): OefPathCommand[] {
    // A native implementation does the work when a host installed one (backend.ts); the TypeScript below is its reference and fallback.
    const viaCore = coreTakesPath(d, 'oef.parsePathData') ? corePath('oef.parsePathData', { d }) : null;
    if (viaCore) return pathCommandsFromCore(viaCore.value as string, viaCore.blobs[0]!);
    if (typeof d !== 'string') throw new OefPathError('path data must be a string', 0);
    let start = 0;
    let end = d.length;
    while (start < end && d.charCodeAt(start) === 0x20) start++;
    while (end > start && d.charCodeAt(end - 1) === 0x20) end--;
    if (start === end) throw new OefPathError('path data is empty; a path needs at least one subpath', 0);
    const tokens = d.slice(start, end).split(SEPARATOR);
    const out: OefPathCommand[] = [];
    let i = 0;
    let afterClose = false;
    let lastCommand = 0;
    const num = (): number => {
        const token = tokens[i];
        if (token === undefined) throw new OefPathError(`path data ends in the middle of a "${tokens[lastCommand]}" segment`, i);
        if (!JSON_NUMBER.test(token)) {
            throw new OefPathError(`token ${i} ("${token}") is not a number in JSON syntax`, i);
        }
        const value = Number(token);
        if (!Number.isFinite(value)) throw new OefPathError(`token ${i} ("${token}") is not a finite number`, i);
        i++;
        return value;
    };
    while (i < tokens.length) {
        const token = tokens[i]!;
        if (token === '') throw new OefPathError(`path data has a leading or trailing comma`, i);
        if (!Object.prototype.hasOwnProperty.call(ARG_COUNT, token)) {
            if (/^[mlcqzhvsta]$/i.test(token)) {
                throw new OefPathError(
                    `command "${token}" (token ${i}) is not in the OEF subset (absolute M, L, C, Q, Z); convert with normalizeSvgPathData`,
                    i,
                );
            }
            if (JSON_NUMBER.test(token) && out.length > 0) {
                throw new OefPathError(`token ${i} ("${token}") repeats the previous command implicitly; write its letter again`, i);
            }
            throw new OefPathError(`token ${i} ("${token}") is not a command letter`, i);
        }
        const type = token as keyof typeof ARG_COUNT;
        if (out.length === 0 && type !== 'M') throw new OefPathError(`path data must start with "M", not "${token}"`, i);
        if (afterClose && type !== 'M') {
            throw new OefPathError(`"${token}" (token ${i}) follows "Z"; a new subpath must start with "M"`, i);
        }
        lastCommand = i;
        i++;
        switch (type) {
            case 'M':
            case 'L':
                out.push({ type, x: num(), y: num() });
                break;
            case 'C':
                out.push({ type, x1: num(), y1: num(), x2: num(), y2: num(), x: num(), y: num() });
                break;
            case 'Q':
                out.push({ type, x1: num(), y1: num(), x: num(), y: num() });
                break;
            case 'Z':
                out.push({ type });
                break;
        }
        afterClose = type === 'Z';
    }
    return out;
}

/** Whether `d` is path data in the strict OEF subset. */
export function isStrictPathData(d: unknown): d is PathData {
    const viaCore = coreTakesPath(d, 'oef.isStrictPathData') ? corePath('oef.isStrictPathData', { d }) : null;
    if (viaCore) return viaCore.value as boolean;
    if (typeof d !== 'string') return false;
    try {
        parsePathData(d);
        return true;
    } catch {
        return false;
    }
}

export interface FormatPathOptions {
    /** Round every number to this many decimal places before writing it. */
    precision?: number;
}

/**
 * Write commands as strict path data, numbers in their shortest round-trip
 * form (`-0` becomes `0`). Throws on a non-finite number.
 */
export function formatPathData(commands: readonly OefPathCommand[], options: FormatPathOptions = {}): PathData {
    const viaCore = coreFormatPathData(commands, options);
    if (viaCore !== null) return viaCore;
    const { precision } = options;
    const n = (v: number): string => formatNumber(v, precision);
    const parts: string[] = [];
    for (const c of commands) {
        switch (c.type) {
            case 'M':
            case 'L':
                parts.push(`${c.type} ${n(c.x)} ${n(c.y)}`);
                break;
            case 'C':
                parts.push(`C ${n(c.x1)} ${n(c.y1)} ${n(c.x2)} ${n(c.y2)} ${n(c.x)} ${n(c.y)}`);
                break;
            case 'Q':
                parts.push(`Q ${n(c.x1)} ${n(c.y1)} ${n(c.x)} ${n(c.y)}`);
                break;
            case 'Z':
                parts.push('Z');
                break;
            default:
                throw new OefPathError(`unknown path command ${JSON.stringify((c as { type?: unknown }).type)}`, parts.length);
        }
    }
    return parts.join(' ');
}

/** `formatPathData` by the native implementation; `null` when the TypeScript should run. */
function coreFormatPathData(commands: readonly OefPathCommand[], options: FormatPathOptions): PathData | null {
    if (!modelCore('oef.formatPathData')) return null;
    const precision = corePrecision(options);
    if (precision === undefined) return null;
    const packed = pathCommandsForCore(commands);
    if (!packed) return null;
    const viaCore = corePath('oef.formatPathData', precision === null ? { types: packed.types } : { types: packed.types, precision }, [packed.numbers]);
    return viaCore ? (viaCore.value as string) : null;
}

function formatNumber(v: number, precision: number | undefined): string {
    if (typeof v !== 'number' || !Number.isFinite(v)) throw new OefPathError(`path coordinate ${String(v)} is not a finite number`, 0);
    let x = v;
    if (precision !== undefined && Math.abs(x) < 1e21) x = Number(x.toFixed(precision));
    return x === 0 ? '0' : String(x);
}

// ── Any SVG path data ────────────────────────────────────────────────

export interface NormalizePathOptions extends FormatPathOptions {}

/**
 * Convert any SVG path data (SVG 1.1 / SVG 2 grammar) into the strict OEF
 * subset: relative commands become absolute, `H`/`V` become `L`, `S`/`T`
 * become `C`/`Q` with their reflected control points, implicit repeats get
 * their own letters, arcs become cubic Béziers (at most 90° each), and a
 * subpath that continues after `Z` gets an explicit `M`.
 */
export function normalizeSvgPathData(d: string, options: NormalizePathOptions = {}): PathData {
    const precision = coreTakesSvgPath(d, 'oef.normalizeSvgPathData') ? corePrecision(options) : undefined;
    const viaCore = precision === undefined ? null : corePath('oef.normalizeSvgPathData', precision === null ? { d } : { d, precision });
    if (viaCore) return viaCore.value as string;
    return formatPathData(parseSvgPathData(d), options);
}

/** Parse any SVG path data into strict-subset commands (see `normalizeSvgPathData`). */
export function parseSvgPathData(d: string): OefPathCommand[] {
    const viaCore = coreTakesSvgPath(d, 'oef.parseSvgPathData') ? corePath('oef.parseSvgPathData', { d }) : null;
    if (viaCore) return pathCommandsFromCore(viaCore.value as string, viaCore.blobs[0]!);
    const s = new SvgScanner(d);
    const out: OefPathCommand[] = [];
    let cx = 0;
    let cy = 0;
    let sx = 0;
    let sy = 0;
    let cubicCtrl: [number, number] | null = null;
    let quadCtrl: [number, number] | null = null;
    let command = '';
    let closed = false; // the current subpath has been closed and nothing drawn since

    s.skipSpace();
    if (s.done()) throw new OefPathError('path data is empty', 0);

    const ensureStart = (): void => {
        // After Z a drawing command starts a new subpath at the old start point.
        if (closed) {
            out.push({ type: 'M', x: sx, y: sy });
            closed = false;
        }
    };

    while (true) {
        s.skipSpace();
        if (s.done()) break;
        const letter = s.peekCommand();
        if (letter) {
            s.pos++;
            command = letter;
        } else {
            if (!command) throw new OefPathError(`path data must start with a command, at ${s.pos}`, s.pos);
            if (command === 'Z' || command === 'z') throw new OefPathError(`unexpected number after "${command}" at ${s.pos}`, s.pos);
            // Implicit repetition: after a moveto, extra pairs are linetos.
            if (command === 'M') command = 'L';
            else if (command === 'm') command = 'l';
        }
        if (out.length === 0 && command !== 'M' && command !== 'm') {
            throw new OefPathError(`path data must start with a moveto, not "${command}"`, s.pos - 1);
        }
        const rel = command === command.toLowerCase();
        const upper = command.toUpperCase();
        const ox = rel ? cx : 0;
        const oy = rel ? cy : 0;
        let nextCubic: [number, number] | null = null;
        let nextQuad: [number, number] | null = null;

        switch (upper) {
            case 'M': {
                const x = s.number() + ox;
                const y = s.number() + oy;
                out.push({ type: 'M', x, y });
                cx = sx = x;
                cy = sy = y;
                closed = false;
                // The next pairs (implicit) are linetos.
                command = rel ? 'l' : 'L';
                break;
            }
            case 'L': {
                const x = s.number() + ox;
                const y = s.number() + oy;
                ensureStart();
                out.push({ type: 'L', x, y });
                cx = x;
                cy = y;
                break;
            }
            case 'H': {
                const x = s.number() + ox;
                ensureStart();
                out.push({ type: 'L', x, y: cy });
                cx = x;
                break;
            }
            case 'V': {
                const y = s.number() + oy;
                ensureStart();
                out.push({ type: 'L', x: cx, y });
                cy = y;
                break;
            }
            case 'C': {
                const x1 = s.number() + ox, y1 = s.number() + oy;
                const x2 = s.number() + ox, y2 = s.number() + oy;
                const x = s.number() + ox, y = s.number() + oy;
                ensureStart();
                out.push({ type: 'C', x1, y1, x2, y2, x, y });
                nextCubic = [x2, y2];
                cx = x;
                cy = y;
                break;
            }
            case 'S': {
                const x2 = s.number() + ox, y2 = s.number() + oy;
                const x = s.number() + ox, y = s.number() + oy;
                const x1: number = cubicCtrl ? 2 * cx - cubicCtrl[0] : cx;
                const y1: number = cubicCtrl ? 2 * cy - cubicCtrl[1] : cy;
                ensureStart();
                out.push({ type: 'C', x1, y1, x2, y2, x, y });
                nextCubic = [x2, y2];
                cx = x;
                cy = y;
                break;
            }
            case 'Q': {
                const x1 = s.number() + ox, y1 = s.number() + oy;
                const x = s.number() + ox, y = s.number() + oy;
                ensureStart();
                out.push({ type: 'Q', x1, y1, x, y });
                nextQuad = [x1, y1];
                cx = x;
                cy = y;
                break;
            }
            case 'T': {
                const x = s.number() + ox, y = s.number() + oy;
                const x1: number = quadCtrl ? 2 * cx - quadCtrl[0] : cx;
                const y1: number = quadCtrl ? 2 * cy - quadCtrl[1] : cy;
                ensureStart();
                out.push({ type: 'Q', x1, y1, x, y });
                nextQuad = [x1, y1];
                cx = x;
                cy = y;
                break;
            }
            case 'A': {
                const rx = s.number();
                const ry = s.number();
                const rotation = s.number();
                const large = s.flag();
                const sweep = s.flag();
                const x = s.number() + ox;
                const y = s.number() + oy;
                ensureStart();
                arcToCubics(out, cx, cy, rx, ry, rotation, large, sweep, x, y);
                cx = x;
                cy = y;
                break;
            }
            case 'Z': {
                if (!closed) out.push({ type: 'Z' }); // a repeated Z closes nothing new
                cx = sx;
                cy = sy;
                closed = true;
                break;
            }
        }
        cubicCtrl = nextCubic;
        quadCtrl = nextQuad;
    }
    return out;
}

class SvgScanner {
    pos = 0;
    constructor(private readonly d: string) {}

    done(): boolean {
        return this.pos >= this.d.length;
    }

    skipSpace(): void {
        while (this.pos < this.d.length && isSpace(this.d.charCodeAt(this.pos))) this.pos++;
    }

    /** Skip whitespace and at most one comma. */
    private skipCommaSpace(): void {
        this.skipSpace();
        if (this.d.charCodeAt(this.pos) === 0x2c) {
            this.pos++;
            this.skipSpace();
        }
    }

    peekCommand(): string | null {
        const ch = this.d[this.pos];
        return ch !== undefined && 'MmLlHhVvCcSsQqTtAaZz'.includes(ch) ? ch : null;
    }

    number(): number {
        this.skipCommaSpace();
        const d = this.d;
        const start = this.pos;
        let p = this.pos;
        if (d[p] === '+' || d[p] === '-') p++;
        let digits = 0;
        while (p < d.length && isDigit(d.charCodeAt(p))) { p++; digits++; }
        if (d[p] === '.') {
            p++;
            while (p < d.length && isDigit(d.charCodeAt(p))) { p++; digits++; }
        }
        if (digits === 0) {
            throw new OefPathError(`expected a number at ${start}${start < d.length ? ` ("${d.slice(start, start + 8)}")` : ' (end of path data)'}`, start);
        }
        if (d[p] === 'e' || d[p] === 'E') {
            let q = p + 1;
            if (d[q] === '+' || d[q] === '-') q++;
            if (q < d.length && isDigit(d.charCodeAt(q))) {
                while (q < d.length && isDigit(d.charCodeAt(q))) q++;
                p = q;
            }
        }
        const value = Number(d.slice(start, p));
        if (!Number.isFinite(value)) throw new OefPathError(`number at ${start} is not finite`, start);
        this.pos = p;
        return value;
    }

    flag(): boolean {
        this.skipCommaSpace();
        const ch = this.d[this.pos];
        if (ch !== '0' && ch !== '1') throw new OefPathError(`expected an arc flag (0 or 1) at ${this.pos}`, this.pos);
        this.pos++;
        return ch === '1';
    }
}

function isSpace(c: number): boolean {
    return c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d || c === 0x0c;
}

function isDigit(c: number): boolean {
    return c >= 0x30 && c <= 0x39;
}

/**
 * Append an SVG elliptical arc from (x1, y1) to (x2, y2) as cubic Béziers,
 * following the SVG implementation notes (endpoint to centre
 * parameterisation, out-of-range radii scaled up).
 */
function arcToCubics(
    out: OefPathCommand[],
    x1: number, y1: number,
    rxIn: number, ryIn: number,
    rotationDeg: number,
    large: boolean, sweep: boolean,
    x2: number, y2: number,
): void {
    if (x1 === x2 && y1 === y2) return; // the arc is omitted
    let rx = Math.abs(rxIn);
    let ry = Math.abs(ryIn);
    if (rx === 0 || ry === 0) {
        out.push({ type: 'L', x: x2, y: y2 });
        return;
    }
    const phi = ((rotationDeg % 360) * Math.PI) / 180;
    const cos = Math.cos(phi);
    const sin = Math.sin(phi);
    const dx = (x1 - x2) / 2;
    const dy = (y1 - y2) / 2;
    const x1p = cos * dx + sin * dy;
    const y1p = -sin * dx + cos * dy;
    const lambda = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry);
    if (lambda > 1) {
        const k = Math.sqrt(lambda);
        rx *= k;
        ry *= k;
    }
    const rx2 = rx * rx;
    const ry2 = ry * ry;
    const num = rx2 * ry2 - rx2 * y1p * y1p - ry2 * x1p * x1p;
    const den = rx2 * y1p * y1p + ry2 * x1p * x1p;
    let coef = den === 0 ? 0 : Math.sqrt(Math.max(0, num / den));
    if (large === sweep) coef = -coef;
    const cxp = (coef * rx * y1p) / ry;
    const cyp = (-coef * ry * x1p) / rx;
    const cx = cos * cxp - sin * cyp + (x1 + x2) / 2;
    const cy = sin * cxp + cos * cyp + (y1 + y2) / 2;

    const ux = (x1p - cxp) / rx;
    const uy = (y1p - cyp) / ry;
    const vx = (-x1p - cxp) / rx;
    const vy = (-y1p - cyp) / ry;
    const theta1 = Math.atan2(uy, ux);
    let delta = Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
    if (!sweep && delta > 0) delta -= 2 * Math.PI;
    else if (sweep && delta < 0) delta += 2 * Math.PI;

    const segments = Math.max(1, Math.ceil(Math.abs(delta) / (Math.PI / 2) - 1e-9));
    const step = delta / segments;
    const k = (4 / 3) * Math.tan(step / 4);
    const map = (ex: number, ey: number): [number, number] => [
        cx + rx * cos * ex - ry * sin * ey,
        cy + rx * sin * ex + ry * cos * ey,
    ];
    let t = theta1;
    for (let i = 0; i < segments; i++) {
        const t2 = i === segments - 1 ? theta1 + delta : t + step;
        const c1 = Math.cos(t), s1 = Math.sin(t);
        const c2 = Math.cos(t2), s2 = Math.sin(t2);
        const [ax, ay] = map(c1 - k * s1, s1 + k * c1);
        const [bx, by] = map(c2 + k * s2, s2 - k * c2);
        const [ex, ey] = i === segments - 1 ? [x2, y2] : map(c2, s2);
        out.push({ type: 'C', x1: ax, y1: ay, x2: bx, y2: by, x: ex, y: ey });
        t = t2;
    }
}
