// Adapted from packages/engine/src/formats/util/deflate.ts (ThreadReady engine, same author).
/**
 * Zero-dependency raw DEFLATE compressor (RFC 1951) and CRC-32.
 *
 * LZ77 with hash chains over the full 32 KiB window and lazy matching (the
 * parameters of zlib's levels), then Huffman coding in blocks of up to
 * `BLOCK_SYMBOLS` symbols. Each block is written as whichever of stored,
 * fixed-Huffman or dynamic-Huffman (RFC 1951 §3.2.7, length-limited
 * canonical codes) is smallest. The output is a pure function of the input
 * and the level, which keeps package writes deterministic.
 */

import { coreNumber, coreResult } from './errors.js';

// ── CRC-32 ───────────────────────────────────────────────────────────

let crcTable: Uint32Array | null = null;

function getCrcTable(): Uint32Array {
    if (crcTable) return crcTable;
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        t[n] = c >>> 0;
    }
    crcTable = t;
    return t;
}

/**
 * Below this many bytes the CRC stays on the TypeScript. A call to a native
 * implementation costs about half a microsecond before any work, and under
 * 4 KiB the Rust port goes a byte at a time, as the TypeScript does
 * (CRC_SLICING_MIN in rust/src/deflate.rs): measured in Node with it compiled
 * to WebAssembly, the TypeScript is faster up to 4 KiB (0.02 against 0.64 µs
 * at 4 bytes, 3.3 against 4.5 µs at 2 KiB) and the native one from there
 * (3.2 against 6.9 µs at 4 KiB). Both give the same value.
 */
const CORE_CRC32_MIN = 4096;

/** CRC-32 (IEEE 802.3, the ZIP / zlib / PNG polynomial). */
export function crc32(data: Uint8Array, start = 0, end = data.length): number {
    // A native implementation does the work when a host installed one (backend.ts); the TypeScript below is its reference and fallback.
    // A small range stays here (CORE_CRC32_MIN).
    const viaCore =
        data instanceof Uint8Array &&
        Number.isInteger(start) &&
        Number.isInteger(end) &&
        start >= 0 &&
        start <= end &&
        end <= data.length &&
        end - start >= CORE_CRC32_MIN
            ? coreResult('oef.crc32', undefined, [start === 0 && end === data.length ? data : data.subarray(start, end)])
            : null;
    if (viaCore) return viaCore.json.value as number;
    const t = getCrcTable();
    let c = 0xffffffff;
    for (let i = start; i < end; i++) c = t[(c ^ data[i]!) & 0xff]! ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
}

// ── Options ──────────────────────────────────────────────────────────

export interface DeflateOptions {
    /**
     * 0 (store only) to 9 (smallest output), with zlib's meaning: higher
     * levels search longer for matches. Default 9.
     */
    level?: number;
}

/** The level `deflateRaw` uses when none is given. */
export const DEFAULT_DEFLATE_LEVEL = 9;

interface LevelConfig {
    /** Search a quarter as long once the previous match is at least this long. */
    good: number;
    /** Do not look for a longer match once the previous one is at least this long. */
    lazy: number;
    /** Stop searching once a match is at least this long. */
    nice: number;
    /** Hash chain links followed per search. */
    chain: number;
}

// zlib's configuration_table (deflate.c), levels 1-9. Every level uses lazy matching here.
const LEVELS: readonly LevelConfig[] = [
    { good: 0, lazy: 0, nice: 0, chain: 0 },
    { good: 4, lazy: 4, nice: 8, chain: 4 },
    { good: 4, lazy: 5, nice: 16, chain: 8 },
    { good: 4, lazy: 6, nice: 32, chain: 32 },
    { good: 4, lazy: 4, nice: 16, chain: 16 },
    { good: 8, lazy: 16, nice: 32, chain: 32 },
    { good: 8, lazy: 16, nice: 128, chain: 128 },
    { good: 8, lazy: 32, nice: 128, chain: 256 },
    { good: 32, lazy: 128, nice: 258, chain: 1024 },
    { good: 32, lazy: 258, nice: 258, chain: 4096 },
];

// ── Constants and tables (RFC 1951 §3.2.5) ───────────────────────────

const MIN_MATCH = 3;
const MAX_MATCH = 258;
const WINDOW = 32768;
const WINDOW_MASK = WINDOW - 1;
const HASH_BITS = 15;
const HASH_MASK = (1 << HASH_BITS) - 1;
/** A 3-byte match this far back costs more than three literals (zlib's TOO_FAR). */
const TOO_FAR = 4096;
/** Symbols per block: zlib's literal buffer at memLevel 8, less one. */
const BLOCK_SYMBOLS = 16383;
const MAX_STORED = 65535;

const LIT_CODES = 286;
const DIST_CODES = 30;
const CL_CODES = 19;
const MAX_BITS = 15;
const MAX_CL_BITS = 7;
const END_OF_BLOCK = 256;

const LEN_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LEN_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DIST_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
const DIST_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
const CL_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

interface Tables {
    /** Match length (3..258) → literal/length symbol (257..285). */
    lengthSymbol: Uint16Array;
    /** Match length → its extra bits value. */
    lengthExtraValue: Uint16Array;
    /** Match length → number of extra bits. */
    lengthExtraBits: Uint8Array;
    /** Distance (1..32768) → distance symbol (0..29). */
    distSymbol: Uint8Array;
    fixedLitLengths: Uint8Array;
    fixedLitCodes: Uint16Array;
    fixedDistLengths: Uint8Array;
    fixedDistCodes: Uint16Array;
}

let TABLES: Tables | null = null;

function tables(): Tables {
    if (TABLES) return TABLES;
    const lengthSymbol = new Uint16Array(MAX_MATCH + 1);
    const lengthExtraValue = new Uint16Array(MAX_MATCH + 1);
    const lengthExtraBits = new Uint8Array(MAX_MATCH + 1);
    for (let len = MIN_MATCH; len <= MAX_MATCH; len++) {
        let i = LEN_BASE.length - 1;
        while (LEN_BASE[i]! > len) i--;
        lengthSymbol[len] = 257 + i;
        lengthExtraValue[len] = len - LEN_BASE[i]!;
        lengthExtraBits[len] = LEN_EXTRA[i]!;
    }
    const distSymbol = new Uint8Array(WINDOW + 1);
    for (let d = 1, i = 0; d <= WINDOW; d++) {
        while (i + 1 < DIST_BASE.length && DIST_BASE[i + 1]! <= d) i++;
        distSymbol[d] = i;
    }
    const fixedLitLengths = new Uint8Array(288);
    fixedLitLengths.fill(8, 0, 144);
    fixedLitLengths.fill(9, 144, 256);
    fixedLitLengths.fill(7, 256, 280);
    fixedLitLengths.fill(8, 280, 288);
    const fixedLitCodes = new Uint16Array(288);
    canonicalCodes(fixedLitLengths, 288, fixedLitCodes);
    const fixedDistLengths = new Uint8Array(DIST_CODES).fill(5);
    const fixedDistCodes = new Uint16Array(DIST_CODES);
    canonicalCodes(fixedDistLengths, DIST_CODES, fixedDistCodes);
    TABLES = { lengthSymbol, lengthExtraValue, lengthExtraBits, distSymbol, fixedLitLengths, fixedLitCodes, fixedDistLengths, fixedDistCodes };
    return TABLES;
}

// ── Bit writer ───────────────────────────────────────────────────────

class BitWriter {
    buf: Uint8Array;
    pos = 0;
    /** Pending bits, fewer than 8 between calls. */
    bitBuf = 0;
    bitCount = 0;

    constructor(capacity: number) {
        this.buf = new Uint8Array(Math.max(64, Math.floor(capacity)));
    }

    /** Make room for `bytes` more output bytes. */
    ensure(bytes: number): void {
        if (this.pos + bytes <= this.buf.length) return;
        const next = new Uint8Array(Math.max(this.buf.length * 2, this.pos + bytes));
        next.set(this.buf.subarray(0, this.pos));
        this.buf = next;
    }

    /** Write the low `count` (at most 16) bits of `value`, least significant first. Room must have been ensured. */
    put(value: number, count: number): void {
        let bb = this.bitBuf | (value << this.bitCount);
        let bc = this.bitCount + count;
        while (bc >= 8) {
            this.buf[this.pos++] = bb & 0xff;
            bb >>>= 8;
            bc -= 8;
        }
        this.bitBuf = bb;
        this.bitCount = bc;
    }

    /** Pad to a byte boundary with zero bits. */
    align(): void {
        if (this.bitCount > 0) {
            this.ensure(1);
            this.buf[this.pos++] = this.bitBuf & 0xff;
            this.bitBuf = 0;
            this.bitCount = 0;
        }
    }

    finish(): Uint8Array {
        this.align();
        return this.buf.slice(0, this.pos);
    }
}

// ── Huffman codes ────────────────────────────────────────────────────

/**
 * Canonical codes (RFC 1951 §3.2.2) for `lengths`, bit-reversed so they can
 * be written least significant bit first.
 */
function canonicalCodes(lengths: Uint8Array, count: number, codes: Uint16Array): void {
    const blCount = new Uint16Array(MAX_BITS + 1);
    for (let i = 0; i < count; i++) blCount[lengths[i]!]!++;
    blCount[0] = 0;
    const next = new Uint16Array(MAX_BITS + 1);
    let code = 0;
    for (let bits = 1; bits <= MAX_BITS; bits++) {
        code = (code + blCount[bits - 1]!) << 1;
        next[bits] = code;
    }
    for (let sym = 0; sym < count; sym++) {
        const len = lengths[sym]!;
        if (len === 0) {
            codes[sym] = 0;
            continue;
        }
        let c = next[len]!++;
        let rev = 0;
        for (let b = 0; b < len; b++) {
            rev = (rev << 1) | (c & 1);
            c >>>= 1;
        }
        codes[sym] = rev;
    }
}

/**
 * Optimal prefix code lengths for `freq`, no longer than `maxBits`.
 *
 * Code lengths come from Moffat and Katajainen's in-place algorithm over the
 * frequencies sorted ascending (ties by symbol, so the result is
 * deterministic). When the longest exceeds `maxBits`, the overflow is folded
 * into `maxBits` and the Kraft sum repaired by lengthening the longest code
 * shorter than the limit, as zlib and miniz do. At least two symbols always
 * get a code: some decoders refuse a code with a single symbol (zlib's
 * deflate makes the same guarantee).
 */
function buildLengths(freq: Uint32Array, count: number, maxBits: number, lengths: Uint8Array): void {
    lengths.fill(0, 0, count);
    let used = 0;
    const keys = new Float64Array(count);
    for (let s = 0; s < count; s++) if (freq[s]! > 0) keys[used++] = freq[s]! * 512 + s;
    if (used <= 1) {
        const s = used === 1 ? keys[0]! % 512 : 0;
        lengths[s] = 1;
        lengths[s === 0 ? 1 : 0] = 1;
        return;
    }
    const sorted = keys.subarray(0, used).sort();
    const syms = new Uint16Array(used);
    const a = new Float64Array(used);
    for (let i = 0; i < used; i++) {
        syms[i] = sorted[i]! % 512;
        a[i] = freq[syms[i]!]!;
    }

    // Moffat & Katajainen, "In-place calculation of minimum-redundancy codes" (1995).
    const n = used;
    a[0] = a[0]! + a[1]!;
    let root = 0;
    let leaf = 2;
    for (let next = 1; next < n - 1; next++) {
        if (leaf >= n || a[root]! < a[leaf]!) {
            a[next] = a[root]!;
            a[root++] = next;
        } else {
            a[next] = a[leaf++]!;
        }
        if (leaf >= n || (root < next && a[root]! < a[leaf]!)) {
            a[next] = a[next]! + a[root]!;
            a[root++] = next;
        } else {
            a[next] = a[next]! + a[leaf++]!;
        }
    }
    a[n - 2] = 0;
    for (let next = n - 3; next >= 0; next--) a[next] = a[a[next]!]! + 1;
    let avbl = 1;
    let usedAtDepth = 0;
    let depth = 0;
    root = n - 2;
    let next = n - 1;
    while (avbl > 0) {
        while (root >= 0 && a[root] === depth) {
            usedAtDepth++;
            root--;
        }
        while (avbl > usedAtDepth) {
            a[next--] = depth;
            avbl--;
        }
        avbl = 2 * usedAtDepth;
        depth++;
        usedAtDepth = 0;
    }

    // a[i] is now the length for the i-th least frequent symbol. Limit it.
    const numCodes = new Uint32Array(Math.max(maxBits, n) + 2);
    for (let i = 0; i < n; i++) numCodes[a[i]!]!++;
    for (let len = maxBits + 1; len < numCodes.length; len++) {
        numCodes[maxBits] += numCodes[len]!;
        numCodes[len] = 0;
    }
    let total = 0;
    for (let len = maxBits; len > 0; len--) total += numCodes[len]! * 2 ** (maxBits - len);
    const full = 2 ** maxBits;
    while (total > full) {
        numCodes[maxBits]!--;
        for (let len = maxBits - 1; len > 0; len--) {
            if (numCodes[len]! > 0) {
                numCodes[len]!--;
                numCodes[len + 1]! += 2;
                break;
            }
        }
        total--;
    }
    // Shortest codes to the most frequent symbols.
    let j = n;
    for (let len = 1; len <= maxBits; len++) {
        for (let k = numCodes[len]!; k > 0; k--) lengths[syms[--j]!] = len;
    }
}

/**
 * Prefix code lengths for symbol frequencies, none longer than `maxBits`
 * (the lengths `deflateRaw` uses; exported for tests).
 */
export function huffmanCodeLengths(freq: ArrayLike<number>, maxBits = MAX_BITS): Uint8Array {
    const f = Uint32Array.from(freq);
    const lengths = new Uint8Array(f.length);
    buildLengths(f, f.length, maxBits, lengths);
    return lengths;
}

// ── Blocks ───────────────────────────────────────────────────────────

/** Symbols of the block being collected, and their statistics. */
class BlockBuffer {
    /** Literal byte, or match length when `dist` is not 0. */
    readonly lit = new Uint16Array(BLOCK_SYMBOLS);
    /** Match distance, 0 for a literal. */
    readonly dist = new Uint16Array(BLOCK_SYMBOLS);
    readonly litFreq = new Uint32Array(LIT_CODES);
    readonly distFreq = new Uint32Array(DIST_CODES);
    count = 0;
    /** Extra bits of the block's lengths and distances. */
    extraBits = 0;
    /** First input byte of the block, and how many bytes its symbols cover. */
    start = 0;
    bytes = 0;

    reset(): void {
        this.start += this.bytes;
        this.bytes = 0;
        this.count = 0;
        this.extraBits = 0;
        this.litFreq.fill(0);
        this.distFreq.fill(0);
    }
}

// Scratch space for writing dynamic blocks.
const scratch = {
    litLengths: new Uint8Array(LIT_CODES),
    litCodes: new Uint16Array(LIT_CODES),
    distLengths: new Uint8Array(DIST_CODES),
    distCodes: new Uint16Array(DIST_CODES),
    allLengths: new Uint8Array(LIT_CODES + DIST_CODES),
    rleSym: new Uint8Array(LIT_CODES + DIST_CODES),
    rleExtra: new Uint8Array(LIT_CODES + DIST_CODES),
    clFreq: new Uint32Array(CL_CODES),
    clLengths: new Uint8Array(CL_CODES),
    clCodes: new Uint16Array(CL_CODES),
};

/** Run-length code `lengths` with the code length alphabet (RFC 1951 §3.2.7). Returns the number of symbols. */
function rleCodeLengths(lengths: Uint8Array, total: number, sym: Uint8Array, extra: Uint8Array): number {
    let k = 0;
    let i = 0;
    while (i < total) {
        const v = lengths[i]!;
        let run = 1;
        while (i + run < total && lengths[i + run] === v) run++;
        i += run;
        if (v === 0) {
            while (run >= 11) {
                const r = Math.min(run, 138);
                sym[k] = 18;
                extra[k++] = r - 11;
                run -= r;
            }
            if (run >= 3) {
                sym[k] = 17;
                extra[k++] = run - 3;
                run = 0;
            }
        } else {
            sym[k] = v;
            extra[k++] = 0;
            run--;
            while (run >= 3) {
                const r = Math.min(run, 6);
                sym[k] = 16;
                extra[k++] = r - 3;
                run -= r;
            }
        }
        for (; run > 0; run--) {
            sym[k] = v;
            extra[k++] = 0;
        }
    }
    return k;
}

function sumBits(freq: Uint32Array, lengths: Uint8Array, count: number): number {
    let bits = 0;
    for (let i = 0; i < count; i++) bits += freq[i]! * lengths[i]!;
    return bits;
}

/** Bits taken by stored blocks holding `len` bytes, starting `bitCount` bits into a byte. */
function storedBits(len: number, bitCount: number): number {
    const chunks = Math.max(1, Math.ceil(len / MAX_STORED));
    const firstPad = (8 - ((bitCount + 3) & 7)) & 7;
    return chunks * (3 + 32) + firstPad + (chunks - 1) * 5 + 8 * len;
}

function writeStored(w: BitWriter, data: Uint8Array, start: number, len: number, final: boolean): void {
    let offset = start;
    let remaining = len;
    do {
        const chunk = Math.min(remaining, MAX_STORED);
        remaining -= chunk;
        w.ensure(chunk + 8);
        w.put(final && remaining === 0 ? 1 : 0, 1);
        w.put(0, 2);
        w.align();
        w.buf[w.pos++] = chunk & 0xff;
        w.buf[w.pos++] = chunk >>> 8;
        w.buf[w.pos++] = ~chunk & 0xff;
        w.buf[w.pos++] = (~chunk >>> 8) & 0xff;
        w.buf.set(data.subarray(offset, offset + chunk), w.pos);
        w.pos += chunk;
        offset += chunk;
    } while (remaining > 0);
}

function writeSymbols(
    w: BitWriter,
    b: BlockBuffer,
    litCodes: Uint16Array,
    litLengths: Uint8Array,
    distCodes: Uint16Array,
    distLengths: Uint8Array,
): void {
    const t = tables();
    const { lit, dist, count } = b;
    for (let i = 0; i < count; i++) {
        const d = dist[i]!;
        if (d === 0) {
            const c = lit[i]!;
            w.put(litCodes[c]!, litLengths[c]!);
        } else {
            const len = lit[i]!;
            const ls = t.lengthSymbol[len]!;
            w.put(litCodes[ls]!, litLengths[ls]!);
            const lb = t.lengthExtraBits[len]!;
            if (lb > 0) w.put(t.lengthExtraValue[len]!, lb);
            const ds = t.distSymbol[d]!;
            w.put(distCodes[ds]!, distLengths[ds]!);
            const db = DIST_EXTRA[ds]!;
            if (db > 0) w.put(d - DIST_BASE[ds]!, db);
        }
    }
    w.put(litCodes[END_OF_BLOCK]!, litLengths[END_OF_BLOCK]!);
}

/** Write the collected symbols as the smallest of a stored, fixed or dynamic block. */
function flushBlock(w: BitWriter, data: Uint8Array, b: BlockBuffer, final: boolean): void {
    const t = tables();
    const s = scratch;
    b.litFreq[END_OF_BLOCK] = 1;

    buildLengths(b.litFreq, LIT_CODES, MAX_BITS, s.litLengths);
    buildLengths(b.distFreq, DIST_CODES, MAX_BITS, s.distLengths);
    let hlit = LIT_CODES;
    while (hlit > 257 && s.litLengths[hlit - 1] === 0) hlit--;
    let hdist = DIST_CODES;
    while (hdist > 1 && s.distLengths[hdist - 1] === 0) hdist--;
    s.allLengths.set(s.litLengths.subarray(0, hlit), 0);
    s.allLengths.set(s.distLengths.subarray(0, hdist), hlit);
    const rleCount = rleCodeLengths(s.allLengths, hlit + hdist, s.rleSym, s.rleExtra);
    s.clFreq.fill(0);
    let clExtraBits = 0;
    for (let i = 0; i < rleCount; i++) {
        const sym = s.rleSym[i]!;
        s.clFreq[sym]!++;
        clExtraBits += sym === 16 ? 2 : sym === 17 ? 3 : sym === 18 ? 7 : 0;
    }
    buildLengths(s.clFreq, CL_CODES, MAX_CL_BITS, s.clLengths);
    let hclen = CL_CODES;
    while (hclen > 4 && s.clLengths[CL_ORDER[hclen - 1]!] === 0) hclen--;

    const dataBits = b.extraBits;
    const dynamicBits =
        3 + 5 + 5 + 4 + 3 * hclen + sumBits(s.clFreq, s.clLengths, CL_CODES) + clExtraBits +
        sumBits(b.litFreq, s.litLengths, LIT_CODES) + sumBits(b.distFreq, s.distLengths, DIST_CODES) + dataBits;
    const fixedBits = 3 + sumBits(b.litFreq, t.fixedLitLengths, LIT_CODES) + sumBits(b.distFreq, t.fixedDistLengths, DIST_CODES) + dataBits;
    const stored = storedBits(b.bytes, w.bitCount);

    if (stored < fixedBits && stored < dynamicBits) {
        writeStored(w, data, b.start, b.bytes, final);
    } else if (fixedBits <= dynamicBits) {
        w.ensure((fixedBits >>> 3) + 8);
        w.put(final ? 1 : 0, 1);
        w.put(1, 2);
        writeSymbols(w, b, t.fixedLitCodes, t.fixedLitLengths, t.fixedDistCodes, t.fixedDistLengths);
    } else {
        w.ensure((dynamicBits >>> 3) + 8);
        canonicalCodes(s.litLengths, LIT_CODES, s.litCodes);
        canonicalCodes(s.distLengths, DIST_CODES, s.distCodes);
        canonicalCodes(s.clLengths, CL_CODES, s.clCodes);
        w.put(final ? 1 : 0, 1);
        w.put(2, 2);
        w.put(hlit - 257, 5);
        w.put(hdist - 1, 5);
        w.put(hclen - 4, 4);
        for (let i = 0; i < hclen; i++) w.put(s.clLengths[CL_ORDER[i]!]!, 3);
        for (let i = 0; i < rleCount; i++) {
            const sym = s.rleSym[i]!;
            w.put(s.clCodes[sym]!, s.clLengths[sym]!);
            if (sym === 16) w.put(s.rleExtra[i]!, 2);
            else if (sym === 17) w.put(s.rleExtra[i]!, 3);
            else if (sym === 18) w.put(s.rleExtra[i]!, 7);
        }
        writeSymbols(w, b, s.litCodes, s.litLengths, s.distCodes, s.distLengths);
    }
    b.reset();
}

// ── LZ77 ─────────────────────────────────────────────────────────────

/** Distance of the match `longestMatch` last returned. */
let matchDistance = 0;

/**
 * The longest match for `pos` longer than `threshold`, following the hash
 * chain from `cand`; 0 when there is none. Sets `matchDistance`.
 */
function longestMatch(
    data: Uint8Array,
    prev: Int32Array,
    pos: number,
    cand: number,
    threshold: number,
    chain: number,
    nice: number,
): number {
    const maxLen = Math.min(MAX_MATCH, data.length - pos);
    if (maxLen <= threshold) return 0;
    if (nice > maxLen) nice = maxLen;
    const limit = pos - WINDOW;
    let best = threshold;
    let bestDist = 0;
    let scanEnd1 = data[pos + best - 1]!;
    let scanEnd = data[pos + best]!;
    const first = data[pos]!;
    const second = data[pos + 1]!;
    while (cand >= 0 && cand >= limit && chain-- > 0) {
        if (data[cand + best] === scanEnd && data[cand + best - 1] === scanEnd1 && data[cand] === first && data[cand + 1] === second) {
            let len = 2;
            while (len < maxLen && data[cand + len] === data[pos + len]) len++;
            if (len > best) {
                best = len;
                bestDist = pos - cand;
                if (len >= nice) break;
                scanEnd1 = data[pos + best - 1]!;
                scanEnd = data[pos + best]!;
            }
        }
        const next = prev[cand & WINDOW_MASK]!;
        if (next >= cand) break; // the slot was reused for a newer position
        cand = next;
    }
    if (bestDist === 0) return 0;
    matchDistance = bestDist;
    return best;
}

/**
 * Raw DEFLATE (RFC 1951). Deterministic: the same input and level always
 * give the same bytes.
 */
export function deflateRaw(data: Uint8Array, options: DeflateOptions = {}): Uint8Array {
    // A level that is not a number is for the TypeScript to refuse.
    const given: unknown = options.level;
    const viaCore =
        data instanceof Uint8Array && (given === undefined || given === null || typeof given === 'number')
            ? coreResult('oef.deflateRaw', typeof given === 'number' ? { level: coreNumber(given) } : undefined, [data])
            : null;
    if (viaCore) return viaCore.blobs[0]!;
    const level = options.level ?? DEFAULT_DEFLATE_LEVEL;
    if (!Number.isInteger(level) || level < 0 || level > 9) throw new RangeError(`Deflate level must be an integer from 0 to 9, not ${level}`);
    const n = data.length;
    const w = new BitWriter(n / 3 + 64);
    if (level === 0) {
        writeStored(w, data, 0, n, true);
        return w.finish();
    }
    const t = tables();
    const cfg = LEVELS[level]!;
    const b = new BlockBuffer();
    const head = new Int32Array(1 << HASH_BITS).fill(-1);
    const prev = new Int32Array(WINDOW).fill(-1);
    const lastHashable = n - MIN_MATCH; // the last position with three bytes to hash
    const { lit: bufLit, dist: bufDist, litFreq, distFreq } = b;

    const literal = (byte: number): void => {
        bufLit[b.count] = byte;
        bufDist[b.count++] = 0;
        litFreq[byte]!++;
        b.bytes++;
        if (b.count === BLOCK_SYMBOLS) flushBlock(w, data, b, false);
    };
    const match = (len: number, dist: number): void => {
        bufLit[b.count] = len;
        bufDist[b.count++] = dist;
        litFreq[t.lengthSymbol[len]!]!++;
        const ds = t.distSymbol[dist]!;
        distFreq[ds]!++;
        b.extraBits += t.lengthExtraBits[len]! + DIST_EXTRA[ds]!;
        b.bytes += len;
        if (b.count === BLOCK_SYMBOLS) flushBlock(w, data, b, false);
    };

    let pos = 0;
    let matchLength = MIN_MATCH - 1;
    let matchDist = 0;
    let available = false; // a literal at pos - 1 is waiting to be emitted
    while (pos < n) {
        let hashHead = -1;
        if (pos <= lastHashable) {
            const h = ((data[pos]! << 10) ^ (data[pos + 1]! << 5) ^ data[pos + 2]!) & HASH_MASK;
            hashHead = head[h]!;
            prev[pos & WINDOW_MASK] = hashHead;
            head[h] = pos;
        }
        const prevLength = matchLength;
        const prevDist = matchDist;
        matchLength = MIN_MATCH - 1;
        if (hashHead >= 0 && prevLength < cfg.lazy && pos - hashHead <= WINDOW) {
            const chain = prevLength >= cfg.good ? cfg.chain >> 2 : cfg.chain;
            const len = longestMatch(data, prev, pos, hashHead, Math.max(prevLength, MIN_MATCH - 1), chain, cfg.nice);
            if (len >= MIN_MATCH && !(len === MIN_MATCH && matchDistance > TOO_FAR)) {
                matchLength = len;
                matchDist = matchDistance;
            }
        }
        if (prevLength >= MIN_MATCH && matchLength <= prevLength) {
            // The match found at pos - 1 is at least as long: take it.
            match(prevLength, prevDist);
            const end = pos - 1 + prevLength;
            for (let p = pos + 1; p < end; p++) {
                if (p > lastHashable) break;
                const h = ((data[p]! << 10) ^ (data[p + 1]! << 5) ^ data[p + 2]!) & HASH_MASK;
                prev[p & WINDOW_MASK] = head[h]!;
                head[h] = p;
            }
            pos = end;
            available = false;
            matchLength = MIN_MATCH - 1;
        } else if (available) {
            literal(data[pos - 1]!);
            pos++;
        } else {
            available = true;
            pos++;
        }
    }
    if (available) literal(data[n - 1]!);
    flushBlock(w, data, b, true);
    return w.finish();
}
