// Adapted from packages/engine/src/formats/util/inflate.ts (ThreadReady engine, same author).
/**
 * Zero-dependency raw DEFLATE decompressor (RFC 1951).
 *
 * Changes from the engine's copy: the output is bounded (`maxOutputLength`)
 * and can be preallocated, byte alignment before a stored block hands any
 * whole bytes the bit reader had buffered back to the byte stream, truncated
 * input always throws instead of being padded with zero bits, and malformed
 * code-length sequences are rejected.
 */

import { coreNumber, coreResult } from './errors.js';

interface HuffmanTable {
    /** Indexed by the next `maxBits` input bits; `symbol | (length << 16)`, or -1. */
    symbols: Int32Array;
    maxBits: number;
}

function buildHuffmanTable(lengths: Uint8Array, count: number): HuffmanTable {
    let maxBits = 0;
    for (let i = 0; i < count; i++) if (lengths[i]! > maxBits) maxBits = lengths[i]!;
    if (maxBits === 0) return { symbols: new Int32Array(1).fill(-1), maxBits: 0 };

    const counts = new Uint16Array(maxBits + 1);
    for (let i = 0; i < count; i++) if (lengths[i]) counts[lengths[i]!]!++;

    const next = new Uint16Array(maxBits + 1);
    let code = 0;
    for (let bits = 1; bits <= maxBits; bits++) {
        code = (code + counts[bits - 1]!) << 1;
        next[bits] = code;
    }

    const size = 1 << maxBits;
    const symbols = new Int32Array(size).fill(-1);
    for (let sym = 0; sym < count; sym++) {
        const len = lengths[sym]!;
        if (len === 0) continue;
        const c = next[len]!++;
        let reversed = 0;
        for (let b = 0; b < len; b++) reversed |= ((c >>> b) & 1) << (len - 1 - b);
        for (let idx = reversed; idx < size; idx += 1 << len) symbols[idx] = sym | (len << 16);
    }
    return { symbols, maxBits };
}

function fixedTables(): { lit: HuffmanTable; dist: HuffmanTable } {
    const lit = new Uint8Array(288);
    for (let i = 0; i <= 143; i++) lit[i] = 8;
    for (let i = 144; i <= 255; i++) lit[i] = 9;
    for (let i = 256; i <= 279; i++) lit[i] = 7;
    for (let i = 280; i <= 287; i++) lit[i] = 8;
    const dist = new Uint8Array(30).fill(5);
    return { lit: buildHuffmanTable(lit, 288), dist: buildHuffmanTable(dist, 30) };
}

let FIXED: { lit: HuffmanTable; dist: HuffmanTable } | null = null;

const LENGTH_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LENGTH_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DIST_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
const DIST_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
const CL_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

class BitReader {
    pos = 0;
    private bitBuf = 0;
    private bitCount = 0;

    constructor(private readonly data: Uint8Array) {}

    readBits(n: number): number {
        if (n === 0) return 0;
        while (this.bitCount < n) {
            if (this.pos >= this.data.length) throw new Error('Inflate: unexpected end of data');
            this.bitBuf |= this.data[this.pos++]! << this.bitCount;
            this.bitCount += 8;
        }
        const value = this.bitBuf & ((1 << n) - 1);
        this.bitBuf >>>= n;
        this.bitCount -= n;
        return value;
    }

    decodeSymbol(table: HuffmanTable): number {
        // Fill up to maxBits, tolerating the end of input: the code may be shorter.
        while (this.bitCount < table.maxBits && this.pos < this.data.length) {
            this.bitBuf |= this.data[this.pos++]! << this.bitCount;
            this.bitCount += 8;
        }
        const entry = table.symbols[this.bitBuf & ((1 << table.maxBits) - 1)];
        if (entry === undefined || entry === -1) throw new Error('Inflate: invalid Huffman code');
        const len = entry >>> 16;
        if (len > this.bitCount) throw new Error('Inflate: unexpected end of data');
        this.bitBuf >>>= len;
        this.bitCount -= len;
        return entry & 0xffff;
    }

    /** Drop the partial byte and hand any whole buffered bytes back to the byte stream. */
    alignToByte(): void {
        const drop = this.bitCount & 7;
        this.bitBuf >>>= drop;
        this.bitCount -= drop;
        this.pos -= this.bitCount >>> 3;
        this.bitBuf = 0;
        this.bitCount = 0;
    }

    readUint16(): number {
        if (this.pos + 2 > this.data.length) throw new Error('Inflate: unexpected end of data');
        const v = this.data[this.pos]! | (this.data[this.pos + 1]! << 8);
        this.pos += 2;
        return v;
    }

    get length(): number {
        return this.data.length;
    }

    get bytes(): Uint8Array {
        return this.data;
    }
}

class Output {
    buf: Uint8Array;
    pos = 0;

    constructor(sizeHint: number, private readonly max: number) {
        this.buf = new Uint8Array(Math.max(256, Math.min(sizeHint, max === Infinity ? sizeHint : max)));
    }

    ensure(extra: number): void {
        const required = this.pos + extra;
        if (required > this.max) throw new Error(`Inflate: output exceeds the limit of ${this.max} bytes`);
        if (required <= this.buf.length) return;
        let size = this.buf.length * 2;
        while (size < required) size *= 2;
        if (size > this.max) size = this.max;
        const next = new Uint8Array(size);
        next.set(this.buf.subarray(0, this.pos));
        this.buf = next;
    }

    copyBack(distance: number, length: number): void {
        if (distance > this.pos) throw new Error('Inflate: back-reference before the start of the output');
        this.ensure(length);
        const buf = this.buf;
        let src = this.pos - distance;
        if (distance >= length) {
            buf.copyWithin(this.pos, src, src + length);
            this.pos += length;
            return;
        }
        for (let i = 0; i < length; i++) buf[this.pos++] = buf[src++]!;
    }

    result(): Uint8Array {
        return this.pos === this.buf.length ? this.buf : this.buf.slice(0, this.pos);
    }
}

/**
 * Decompress raw DEFLATE data. Throws when the output would exceed
 * `maxOutputLength` bytes, and on any malformed or truncated input.
 * `sizeHint` (e.g. the declared uncompressed size) sizes the first buffer.
 */
export function inflateRaw(data: Uint8Array, maxOutputLength = Infinity, sizeHint = data.length * 4): Uint8Array {
    // A native implementation does the work when a host installed one (backend.ts); the TypeScript below is its
    // reference and fallback. It keeps the cases its own first buffer decides: a limit or a hint that is not a
    // number, and a first buffer too large to count on.
    const viaCore =
        data instanceof Uint8Array &&
        typeof maxOutputLength === 'number' &&
        typeof sizeHint === 'number' &&
        !Number.isNaN(maxOutputLength) &&
        !Number.isNaN(sizeHint) &&
        Math.min(sizeHint, maxOutputLength) <= 0x40000000
            ? coreResult('oef.inflateRaw', { maxOutputLength: coreNumber(maxOutputLength), sizeHint: coreNumber(sizeHint) }, [data])
            : null;
    if (viaCore) return viaCore.blobs[0]!;
    const bits = new BitReader(data);
    const out = new Output(sizeHint, maxOutputLength);
    let final = false;
    while (!final) {
        final = bits.readBits(1) === 1;
        const type = bits.readBits(2);
        if (type === 0) {
            bits.alignToByte();
            const len = bits.readUint16();
            const nlen = bits.readUint16();
            if ((len ^ nlen) !== 0xffff) throw new Error('Inflate: invalid stored block length');
            if (bits.pos + len > bits.length) throw new Error('Inflate: unexpected end of data');
            out.ensure(len);
            out.buf.set(bits.bytes.subarray(bits.pos, bits.pos + len), out.pos);
            out.pos += len;
            bits.pos += len;
        } else if (type === 1) {
            if (!FIXED) FIXED = fixedTables();
            inflateBlock(bits, out, FIXED.lit, FIXED.dist);
        } else if (type === 2) {
            const { lit, dist } = readDynamicTables(bits);
            inflateBlock(bits, out, lit, dist);
        } else {
            throw new Error('Inflate: invalid block type 3');
        }
    }
    return out.result();
}

function inflateBlock(bits: BitReader, out: Output, lit: HuffmanTable, dist: HuffmanTable): void {
    for (;;) {
        const sym = bits.decodeSymbol(lit);
        if (sym < 256) {
            out.ensure(1);
            out.buf[out.pos++] = sym;
        } else if (sym === 256) {
            return;
        } else {
            const li = sym - 257;
            if (li >= LENGTH_BASE.length) throw new Error(`Inflate: invalid length code ${sym}`);
            const length = LENGTH_BASE[li]! + bits.readBits(LENGTH_EXTRA[li]!);
            const di = bits.decodeSymbol(dist);
            if (di >= DIST_BASE.length) throw new Error(`Inflate: invalid distance code ${di}`);
            const distance = DIST_BASE[di]! + bits.readBits(DIST_EXTRA[di]!);
            out.copyBack(distance, length);
        }
    }
}

function readDynamicTables(bits: BitReader): { lit: HuffmanTable; dist: HuffmanTable } {
    const hlit = bits.readBits(5) + 257;
    const hdist = bits.readBits(5) + 1;
    const hclen = bits.readBits(4) + 4;
    if (hlit > 286 || hdist > 30) throw new Error('Inflate: too many length or distance codes');

    const clLengths = new Uint8Array(19);
    for (let i = 0; i < hclen; i++) clLengths[CL_ORDER[i]!] = bits.readBits(3);
    const clTable = buildHuffmanTable(clLengths, 19);

    const total = hlit + hdist;
    const lengths = new Uint8Array(total);
    let i = 0;
    while (i < total) {
        const sym = bits.decodeSymbol(clTable);
        let repeat: number;
        let value: number;
        if (sym < 16) {
            lengths[i++] = sym;
            continue;
        } else if (sym === 16) {
            if (i === 0) throw new Error('Inflate: code length repeat with no previous length');
            value = lengths[i - 1]!;
            repeat = 3 + bits.readBits(2);
        } else if (sym === 17) {
            value = 0;
            repeat = 3 + bits.readBits(3);
        } else {
            value = 0;
            repeat = 11 + bits.readBits(7);
        }
        if (i + repeat > total) throw new Error('Inflate: code lengths overflow');
        lengths.fill(value, i, i + repeat);
        i += repeat;
    }
    if (lengths[256] === 0) throw new Error('Inflate: no end-of-block code');
    return {
        lit: buildHuffmanTable(lengths.subarray(0, hlit), hlit),
        dist: buildHuffmanTable(lengths.subarray(hlit), hdist),
    };
}
