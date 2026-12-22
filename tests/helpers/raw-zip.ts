/**
 * Build ZIP archives byte by byte, including ones the library's writer
 * refuses to make, to test the reader's defences.
 */

import { crc32 } from '../../src/deflate.js';

export interface RawEntry {
    name: string;
    /** Bytes as stored in the archive (compressed when `method` is 8). */
    data: Uint8Array;
    method?: number;
    /** Uncompressed bytes, for the default CRC and size. Default `data`. */
    uncompressed?: Uint8Array;
    crc?: number;
    size?: number;
    flags?: number;
    localName?: string;
    localExtra?: Uint8Array;
    centralExtra?: Uint8Array;
    /** Point the central directory record at this offset instead of the entry's own local header. */
    centralOffset?: number;
    /** Leave the local header and data out (for overlap tests): the central record is still written. */
    centralOnly?: boolean;
}

export interface RawZipOptions {
    diskNumber?: number;
    totalEntries?: number;
    zip64Locator?: boolean;
    comment?: Uint8Array;
}

const enc = (s: string): Uint8Array => new TextEncoder().encode(s);

export function buildRawZip(entries: RawEntry[], options: RawZipOptions = {}): Uint8Array {
    const chunks: Uint8Array[] = [];
    let offset = 0;
    const push = (b: Uint8Array): void => {
        chunks.push(b);
        offset += b.length;
    };
    const offsets: number[] = [];
    for (const e of entries) {
        offsets.push(offset);
        if (e.centralOnly) continue;
        const name = enc(e.localName ?? e.name);
        const extra = e.localExtra ?? new Uint8Array(0);
        const raw = e.uncompressed ?? e.data;
        const h = new Uint8Array(30);
        const v = new DataView(h.buffer);
        v.setUint32(0, 0x04034b50, true);
        v.setUint16(4, 20, true);
        v.setUint16(6, e.flags ?? 0x0800, true);
        v.setUint16(8, e.method ?? 0, true);
        v.setUint16(12, 0x21, true);
        v.setUint32(14, e.crc ?? crc32(raw), true);
        v.setUint32(18, e.data.length, true);
        v.setUint32(22, e.size ?? raw.length, true);
        v.setUint16(26, name.length, true);
        v.setUint16(28, extra.length, true);
        push(h);
        push(name);
        push(extra);
        push(e.data);
    }
    const cdStart = offset;
    entries.forEach((e, i) => {
        const name = enc(e.name);
        const extra = e.centralExtra ?? new Uint8Array(0);
        const raw = e.uncompressed ?? e.data;
        const h = new Uint8Array(46);
        const v = new DataView(h.buffer);
        v.setUint32(0, 0x02014b50, true);
        v.setUint16(4, 20, true);
        v.setUint16(6, 20, true);
        v.setUint16(8, e.flags ?? 0x0800, true);
        v.setUint16(10, e.method ?? 0, true);
        v.setUint16(14, 0x21, true);
        v.setUint32(16, e.crc ?? crc32(raw), true);
        v.setUint32(20, e.data.length, true);
        v.setUint32(24, e.size ?? raw.length, true);
        v.setUint16(28, name.length, true);
        v.setUint16(30, extra.length, true);
        v.setUint32(42, e.centralOffset ?? offsets[i]!, true);
        push(h);
        push(name);
        push(extra);
    });
    const cdSize = offset - cdStart;
    if (options.zip64Locator) {
        const loc = new Uint8Array(20);
        new DataView(loc.buffer).setUint32(0, 0x07064b50, true);
        push(loc);
    }
    const comment = options.comment ?? new Uint8Array(0);
    const eocd = new Uint8Array(22);
    const v = new DataView(eocd.buffer);
    v.setUint32(0, 0x06054b50, true);
    v.setUint16(4, options.diskNumber ?? 0, true);
    v.setUint16(8, options.totalEntries ?? entries.length, true);
    v.setUint16(10, options.totalEntries ?? entries.length, true);
    v.setUint32(12, cdSize, true);
    v.setUint32(16, cdStart, true);
    v.setUint16(20, comment.length, true);
    push(eocd);
    push(comment);
    const out = new Uint8Array(offset);
    let p = 0;
    for (const c of chunks) {
        out.set(c, p);
        p += c.length;
    }
    return out;
}

/** A local file header + name + data, for embedding inside another entry. */
export function localRecord(name: string, data: Uint8Array): Uint8Array {
    const n = enc(name);
    const h = new Uint8Array(30 + n.length + data.length);
    const v = new DataView(h.buffer);
    v.setUint32(0, 0x04034b50, true);
    v.setUint16(4, 20, true);
    v.setUint16(6, 0x0800, true);
    v.setUint32(14, crc32(data), true);
    v.setUint32(18, data.length, true);
    v.setUint32(22, data.length, true);
    v.setUint16(26, n.length, true);
    h.set(n, 30);
    h.set(data, 30 + n.length);
    return h;
}
