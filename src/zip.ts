/**
 * ZIP writer and reader for OEF packages (SPEC.md §2.1, §12).
 *
 * The writer produces the restricted ZIP OEF requires: stored or deflated
 * entries, UTF-8 names (general purpose bit 11), no data descriptors, no
 * extra fields, no ZIP64, deterministic bytes. The reader works from the
 * central directory, accepts only stored and deflated entries, and refuses
 * encryption, ZIP64, multi-disk archives, unsafe or duplicate names,
 * overlapping entries and implausible sizes before it decompresses anything.
 */

import { crc32, deflateRaw } from './deflate.js';
import { inflateRaw } from './inflate.js';
import { utf8Decode, utf8Encode } from './utf8.js';
import { OefError, coreNumber, coreResult } from './errors.js';
import { isWellFormed } from './jcs.js';

export type ZipCompression = 'store' | 'deflate';

/** Raised for any archive the reader refuses or the writer cannot write. An `OefError`, as every error a reader raises. */
export class ZipError extends OefError {
    constructor(message: string) {
        super(message);
        this.name = 'ZipError';
    }
}

/** The classes of this module's errors, for errors a native implementation reports (errors.ts). */
const ZIP_ERRORS = { ZipError: (message: string): Error => new ZipError(message) };

const SIG_LOCAL = 0x04034b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_EOCD = 0x06054b50;
const SIG_ZIP64_LOCATOR = 0x07064b50;

const FLAG_ENCRYPTED = 0x0001;
const FLAG_STRONG_ENCRYPTION = 0x0040;
const FLAG_UTF8 = 0x0800;
const FLAG_MASKED_HEADERS = 0x2000;

const MAX_U16 = 0xffff;
const MAX_U32 = 0xffffffff;

// ── Names ────────────────────────────────────────────────────────────

/**
 * Why `name` is not a safe OEF entry name (SPEC.md §2.1), or `null` when it
 * is. Names use `/`, must not start with `/`, and must not contain a `.` or
 * `..` segment, a backslash or a NUL. A trailing `/` marks a directory.
 */
export function zipNameProblem(name: string): string | null {
    if (name.length === 0) return 'is empty';
    if (name.charCodeAt(0) === 0x2f) return 'starts with "/"';
    if (name.includes('\\')) return 'contains a backslash';
    if (name.includes('\u0000')) return 'contains a NUL character';
    const segments = name.split('/');
    if (segments[segments.length - 1] === '') segments.pop();
    for (const segment of segments) {
        if (segment === '.' || segment === '..') return `contains a "${segment}" segment`;
    }
    return null;
}

// ── DOS date and time ────────────────────────────────────────────────

/** 1980-01-01 00:00:00, the earliest DOS timestamp. */
const DOS_EPOCH = { date: (1 << 5) | 1, time: 0 };

/**
 * DOS date and time words for `when`, from its UTC fields. Dates before 1980
 * become the DOS epoch; dates after 2107 are clamped to the last DOS second.
 */
export function dosDateTime(when?: Date | string | number): { date: number; time: number } {
    if (when === undefined) return DOS_EPOCH;
    const d = when instanceof Date ? when : new Date(when);
    const ms = d.getTime();
    if (!Number.isFinite(ms)) throw new ZipError(`Invalid ZIP modification date: ${String(when)}`);
    const year = d.getUTCFullYear();
    if (year < 1980) return DOS_EPOCH;
    if (year > 2107) return { date: (127 << 9) | (12 << 5) | 31, time: (23 << 11) | (59 << 5) | 29 };
    return {
        date: ((year - 1980) << 9) | ((d.getUTCMonth() + 1) << 5) | d.getUTCDate(),
        time: (d.getUTCHours() << 11) | (d.getUTCMinutes() << 5) | (d.getUTCSeconds() >> 1),
    };
}

// ── Writer ───────────────────────────────────────────────────────────

export interface ZipWriteEntry {
    /** Entry name: UTF-8, `/`-separated, safe (see `zipNameProblem`). */
    name: string;
    data: Uint8Array;
    /** Overrides `ZipWriteOptions.compression` for this entry. */
    compression?: ZipCompression;
}

export interface ZipWriteOptions {
    /** Default method for entries that do not choose one. Default `deflate`. */
    compression?: ZipCompression;
    /** Modification time written on every entry. Default 1980-01-01 00:00 (the DOS epoch). */
    modified?: Date | string | number;
    /**
     * Store a `deflate` entry instead when deflating does not make it
     * smaller. Default true.
     */
    storeIfLarger?: boolean;
    /** DEFLATE level for deflated entries, 1 (fastest) to 9 (smallest). Default 9. */
    level?: number;
}

interface PreparedEntry {
    nameBytes: Uint8Array;
    method: 0 | 8;
    crc: number;
    size: number;
    payload: Uint8Array;
    isDirectory: boolean;
    offset: number;
}

/**
 * Write a ZIP archive. Entries are written in the order given; the same
 * input always gives the same bytes.
 */
export function writeZip(entries: readonly ZipWriteEntry[], options: ZipWriteOptions = {}): Uint8Array {
    // A native implementation does the work when a host installed one (backend.ts); the TypeScript below is its reference and fallback.
    const viaCore = coreWriteZip(entries, options);
    if (viaCore) return viaCore;
    if (entries.length >= MAX_U16) throw new ZipError(`Too many entries (${entries.length}); OEF archives hold at most 65534 (SPEC.md §2.1)`);
    const { date, time } = dosDateTime(options.modified);
    const defaultMethod = options.compression ?? 'deflate';
    const storeIfLarger = options.storeIfLarger ?? true;
    const seen = new Set<string>();
    const prepared: PreparedEntry[] = [];
    let offset = 0;

    for (const entry of entries) {
        const problem = zipNameProblem(entry.name);
        if (problem) throw new ZipError(`Entry name "${entry.name}" ${problem}`);
        if (seen.has(entry.name)) throw new ZipError(`Duplicate entry name "${entry.name}"`);
        seen.add(entry.name);
        if (!(entry.data instanceof Uint8Array)) throw new ZipError(`Entry "${entry.name}" data is not a Uint8Array`);
        const isDirectory = entry.name.endsWith('/');
        if (isDirectory && entry.data.length > 0) throw new ZipError(`Directory entry "${entry.name}" has data`);

        const nameBytes = utf8Encode(entry.name);
        if (nameBytes.length > MAX_U16) throw new ZipError(`Entry name "${entry.name.slice(0, 40)}…" is too long`);
        const size = entry.data.length;
        let method: 0 | 8 = 0;
        let payload = entry.data;
        if ((entry.compression ?? defaultMethod) === 'deflate' && size > 0) {
            const deflated = deflateRaw(entry.data, { level: options.level });
            if (!storeIfLarger || deflated.length < size) {
                method = 8;
                payload = deflated;
            }
        }
        if (size >= MAX_U32 || payload.length >= MAX_U32) {
            throw new ZipError(`Entry "${entry.name}" is too large for a ZIP without ZIP64`);
        }
        prepared.push({ nameBytes, method, crc: crc32(entry.data), size, payload, isDirectory, offset });
        offset += 30 + nameBytes.length + payload.length;
        if (offset >= MAX_U32) throw new ZipError('Archive is too large for a ZIP without ZIP64');
    }

    const cdOffset = offset;
    let cdSize = 0;
    for (const p of prepared) cdSize += 46 + p.nameBytes.length;
    if (cdOffset + cdSize + 22 >= MAX_U32) throw new ZipError('Archive is too large for a ZIP without ZIP64');

    const out = new Uint8Array(cdOffset + cdSize + 22);
    const view = new DataView(out.buffer);
    let pos = 0;

    for (const p of prepared) {
        const versionNeeded = p.method === 8 || p.isDirectory ? 20 : 10;
        view.setUint32(pos, SIG_LOCAL, true);
        view.setUint16(pos + 4, versionNeeded, true);
        view.setUint16(pos + 6, FLAG_UTF8, true);
        view.setUint16(pos + 8, p.method, true);
        view.setUint16(pos + 10, time, true);
        view.setUint16(pos + 12, date, true);
        view.setUint32(pos + 14, p.crc, true);
        view.setUint32(pos + 18, p.payload.length, true);
        view.setUint32(pos + 22, p.size, true);
        view.setUint16(pos + 26, p.nameBytes.length, true);
        view.setUint16(pos + 28, 0, true);
        out.set(p.nameBytes, pos + 30);
        out.set(p.payload, pos + 30 + p.nameBytes.length);
        pos += 30 + p.nameBytes.length + p.payload.length;
    }

    for (const p of prepared) {
        const versionNeeded = p.method === 8 || p.isDirectory ? 20 : 10;
        view.setUint32(pos, SIG_CENTRAL, true);
        view.setUint16(pos + 4, (3 << 8) | 20, true); // made by: Unix, 2.0 (so the mode bits below apply)
        view.setUint16(pos + 6, versionNeeded, true);
        view.setUint16(pos + 8, FLAG_UTF8, true);
        view.setUint16(pos + 10, p.method, true);
        view.setUint16(pos + 12, time, true);
        view.setUint16(pos + 14, date, true);
        view.setUint32(pos + 16, p.crc, true);
        view.setUint32(pos + 20, p.payload.length, true);
        view.setUint32(pos + 24, p.size, true);
        view.setUint16(pos + 28, p.nameBytes.length, true);
        view.setUint16(pos + 30, 0, true); // extra
        view.setUint16(pos + 32, 0, true); // comment
        view.setUint16(pos + 34, 0, true); // disk
        view.setUint16(pos + 36, 0, true); // internal attributes
        const mode = p.isDirectory ? 0o40755 : 0o100644;
        view.setUint32(pos + 38, ((mode << 16) | (p.isDirectory ? 0x10 : 0)) >>> 0, true);
        view.setUint32(pos + 42, p.offset, true);
        out.set(p.nameBytes, pos + 46);
        pos += 46 + p.nameBytes.length;
    }

    view.setUint32(pos, SIG_EOCD, true);
    view.setUint16(pos + 4, 0, true);
    view.setUint16(pos + 6, 0, true);
    view.setUint16(pos + 8, prepared.length, true);
    view.setUint16(pos + 10, prepared.length, true);
    view.setUint32(pos + 12, cdSize, true);
    view.setUint32(pos + 16, cdOffset, true);
    view.setUint16(pos + 20, 0, true);
    return out;
}

/** `'deflate'`, or `'store'` for anything else that is not `undefined` or `null`: how `writeZip` reads a method. */
function methodArgument(method: unknown): ZipCompression | undefined {
    return method === undefined || method === null ? undefined : method === 'deflate' ? 'deflate' : 'store';
}

/**
 * `writeZip` by the native implementation; `null` when the TypeScript should
 * run: there is none, or the arguments are not what the types say (the
 * TypeScript says what is wrong with them).
 */
function coreWriteZip(entries: readonly ZipWriteEntry[], options: ZipWriteOptions): Uint8Array | null {
    if (!Array.isArray(entries) || options === null || typeof options !== 'object') return null;
    const level: unknown = options.level;
    if (level !== undefined && level !== null && typeof level !== 'number') return null;
    let modified: number | undefined;
    if (options.modified !== undefined) {
        const when = options.modified;
        modified = (when instanceof Date ? when : new Date(when)).getTime();
        if (!Number.isFinite(modified)) return null;
    }
    const list: { name: string; compression?: ZipCompression }[] = [];
    const blobs: Uint8Array[] = [];
    for (const entry of entries as readonly unknown[]) {
        if (entry === null || typeof entry !== 'object') return null;
        const { name, data, compression } = entry as { name?: unknown; data?: unknown; compression?: unknown };
        if (typeof name !== 'string' || !isWellFormed(name) || !(data instanceof Uint8Array)) return null;
        list.push({ name, compression: methodArgument(compression) });
        blobs.push(data);
    }
    const viaCore = coreResult(
        'oef.writeZip',
        {
            entries: list,
            compression: methodArgument(options.compression),
            modified,
            storeIfLarger: !!(options.storeIfLarger ?? true),
            level: typeof level === 'number' ? coreNumber(level) : undefined,
        },
        blobs,
        ZIP_ERRORS,
    );
    return viaCore ? viaCore.blobs[0]! : null;
}

// ── Reader ───────────────────────────────────────────────────────────

const MiB = 1024 * 1024;

export interface ZipReadOptions {
    /** Largest uncompressed entry accepted. Default 256 MiB. */
    maxEntrySize?: number;
    /** Largest total uncompressed size accepted. Default 1 GiB. */
    maxTotalSize?: number;
    /** Largest uncompressed:compressed ratio accepted for large entries. Default 1000. */
    maxCompressionRatio?: number;
    /** Entries at or below this uncompressed size skip the ratio check. Default 1 MiB. */
    ratioCheckThreshold?: number;
    /** Most entries accepted. Default 65534: a count of 65535 is the ZIP64 marker (SPEC.md §2.1). */
    maxEntries?: number;
}

export const DEFAULT_ZIP_LIMITS: Required<ZipReadOptions> = {
    maxEntrySize: 256 * MiB,
    maxTotalSize: 1024 * MiB,
    maxCompressionRatio: 1000,
    ratioCheckThreshold: MiB,
    maxEntries: MAX_U16 - 1,
};

export interface ZipEntryInfo {
    name: string;
    /** 0 (stored) or 8 (deflated). */
    method: 0 | 8;
    /** General purpose bit flag. */
    flags: number;
    crc32: number;
    compressedSize: number;
    /** Uncompressed size, from the central directory. */
    size: number;
    isDirectory: boolean;
    /** Offset of the local file header. */
    localHeaderOffset: number;
    /** Length of the local header's extra field. */
    localExtraLength: number;
    /** Offset of the entry's data. */
    dataOffset: number;
}

/**
 * A ZIP archive, validated on construction. Entries are listed in central
 * directory order; `read` decompresses one and checks its size and CRC-32.
 */
export class ZipReader {
    readonly entries: readonly ZipEntryInfo[];
    private readonly bytes: Uint8Array;
    private readonly byName = new Map<string, ZipEntryInfo>();

    constructor(bytes: Uint8Array, options: ZipReadOptions = {}) {
        this.bytes = bytes;
        const limits = { ...DEFAULT_ZIP_LIMITS, ...stripUndefined(options) };
        // A native implementation lists the archive when a host installed one (backend.ts); the TypeScript is its reference and fallback.
        const limitArgs = bytes instanceof Uint8Array ? zipLimitArguments(options) : null;
        const viaCore = limitArgs ? coreResult('oef.zipEntries', limitArgs, [bytes], ZIP_ERRORS) : null;
        this.entries = viaCore ? (viaCore.json.value as ZipEntryInfo[]) : parseArchive(bytes, limits);
        for (const entry of this.entries) this.byName.set(entry.name, entry);
    }

    has(name: string): boolean {
        return this.byName.has(name);
    }

    get(name: string): ZipEntryInfo | undefined {
        return this.byName.get(name);
    }

    /** The entry's uncompressed bytes. Throws when it is missing or corrupt. */
    read(nameOrEntry: string | ZipEntryInfo): Uint8Array {
        const entry = typeof nameOrEntry === 'string' ? this.byName.get(nameOrEntry) : nameOrEntry;
        if (!entry) throw new ZipError(`No entry named "${String(nameOrEntry)}"`);
        if (entry.isDirectory) return new Uint8Array(0);
        const raw = this.bytes.subarray(entry.dataOffset, entry.dataOffset + entry.compressedSize);
        let data: Uint8Array;
        if (entry.method === 0) {
            data = raw.slice();
        } else {
            try {
                data = inflateRaw(raw, entry.size, entry.size);
            } catch (e) {
                throw new ZipError(`Entry "${entry.name}" could not be decompressed: ${(e as Error).message}`);
            }
            if (data.length !== entry.size) {
                throw new ZipError(`Entry "${entry.name}" decompressed to ${data.length} bytes, but the central directory says ${entry.size}`);
            }
        }
        const crc = crc32(data);
        if (crc !== entry.crc32) {
            throw new ZipError(`Entry "${entry.name}" failed its CRC-32 check (expected ${hex32(entry.crc32)}, got ${hex32(crc)})`);
        }
        return data;
    }
}

/** Every file entry (directories skipped) with its data, in central directory order. */
export function readZip(bytes: Uint8Array, options?: ZipReadOptions): { name: string; data: Uint8Array }[] {
    // A native implementation does the work when a host installed one (backend.ts); the TypeScript below is its reference and fallback.
    const limitArgs = bytes instanceof Uint8Array ? zipLimitArguments(options === undefined ? {} : options) : null;
    const viaCore = limitArgs ? coreResult('oef.readZip', limitArgs, [bytes], ZIP_ERRORS) : null;
    if (viaCore) {
        // A stored file is taken from `bytes` here, as `ZipReader.read` takes it; an inflated one is a blob.
        const stored = viaCore.json.stored as ([number, number] | null)[];
        let inflated = 0;
        return (viaCore.json.value as string[]).map((name, i) => {
            const range = stored[i];
            return { name, data: range ? bytes.subarray(range[0], range[0] + range[1]).slice() : viaCore.blobs[inflated++]! };
        });
    }
    const zip = new ZipReader(bytes, options);
    return zip.entries.filter((e) => !e.isDirectory).map((e) => ({ name: e.name, data: zip.read(e) }));
}

/**
 * @internal The reader's limits as an operation's arguments, or `null` when
 * one of them is not a number (the TypeScript decides what that means).
 */
export function zipLimitArguments(options: ZipReadOptions): Record<string, number | string> | null {
    if (options === null || typeof options !== 'object') return null;
    const limits: Record<string, unknown> = { ...DEFAULT_ZIP_LIMITS, ...stripUndefined(options) };
    const out: Record<string, number | string> = {};
    for (const key of Object.keys(DEFAULT_ZIP_LIMITS)) {
        const limit = limits[key];
        if (typeof limit !== 'number' || Number.isNaN(limit)) return null;
        out[key] = coreNumber(limit);
    }
    return out;
}

function hex32(n: number): string {
    return `0x${n.toString(16).padStart(8, '0')}`;
}

function stripUndefined<T extends object>(o: T): Partial<T> {
    const out: Partial<T> = {};
    for (const [k, v] of Object.entries(o)) if (v !== undefined) (out as Record<string, unknown>)[k] = v;
    return out;
}

function parseArchive(bytes: Uint8Array, limits: Required<ZipReadOptions>): ZipEntryInfo[] {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const len = bytes.length;
    if (len < 22) throw new ZipError('Not a ZIP archive: too short');

    // End of central directory: the record whose comment runs exactly to the end.
    let eocd = -1;
    for (let i = len - 22; i >= Math.max(0, len - 22 - MAX_U16); i--) {
        if (view.getUint32(i, true) === SIG_EOCD && i + 22 + view.getUint16(i + 20, true) === len) {
            eocd = i;
            break;
        }
    }
    if (eocd < 0) throw new ZipError('Not a ZIP archive, or truncated: end of central directory not found');

    if (eocd >= 20 && view.getUint32(eocd - 20, true) === SIG_ZIP64_LOCATOR) {
        throw new ZipError('ZIP64 archives are not allowed in OEF 0.1');
    }
    const diskNumber = view.getUint16(eocd + 4, true);
    const cdDisk = view.getUint16(eocd + 6, true);
    const entriesOnDisk = view.getUint16(eocd + 8, true);
    const totalEntries = view.getUint16(eocd + 10, true);
    const cdSize = view.getUint32(eocd + 12, true);
    const cdOffset = view.getUint32(eocd + 16, true);
    if (totalEntries === MAX_U16 || entriesOnDisk === MAX_U16 || cdSize === MAX_U32 || cdOffset === MAX_U32) {
        throw new ZipError('ZIP64 archives are not allowed in OEF 0.1');
    }
    if (diskNumber !== 0 || cdDisk !== 0 || entriesOnDisk !== totalEntries) {
        throw new ZipError('Multi-disk (spanned or split) archives are not allowed');
    }
    if (totalEntries > limits.maxEntries) {
        throw new ZipError(`Archive has ${totalEntries} entries, more than the limit of ${limits.maxEntries}`);
    }
    if (cdOffset + cdSize > eocd) throw new ZipError('Central directory lies outside the archive (truncated?)');

    const entries: ZipEntryInfo[] = [];
    const names = new Set<string>();
    let total = 0;
    let pos = cdOffset;
    const cdEnd = cdOffset + cdSize;

    for (let n = 0; n < totalEntries; n++) {
        if (pos + 46 > cdEnd) throw new ZipError('Central directory is truncated');
        if (view.getUint32(pos, true) !== SIG_CENTRAL) throw new ZipError(`Bad central directory signature at offset ${pos}`);
        const flags = view.getUint16(pos + 8, true);
        const method = view.getUint16(pos + 10, true);
        const crc = view.getUint32(pos + 16, true);
        const compressedSize = view.getUint32(pos + 20, true);
        const size = view.getUint32(pos + 24, true);
        const nameLen = view.getUint16(pos + 28, true);
        const extraLen = view.getUint16(pos + 30, true);
        const commentLen = view.getUint16(pos + 32, true);
        const diskStart = view.getUint16(pos + 34, true);
        const localOffset = view.getUint32(pos + 42, true);
        const recordEnd = pos + 46 + nameLen + extraLen + commentLen;
        if (recordEnd > cdEnd) throw new ZipError('Central directory is truncated');

        const nameBytes = bytes.subarray(pos + 46, pos + 46 + nameLen);
        let name: string;
        try {
            name = utf8Decode(nameBytes);
        } catch {
            throw new ZipError(`Entry name at offset ${pos} is not valid UTF-8`);
        }
        const label = `Entry "${name}"`;

        if (flags & (FLAG_ENCRYPTED | FLAG_STRONG_ENCRYPTION | FLAG_MASKED_HEADERS)) {
            throw new ZipError(`${label} is encrypted; OEF packages must not be encrypted`);
        }
        if (method !== 0 && method !== 8) {
            throw new ZipError(`${label} uses compression method ${method}; only stored (0) and deflate (8) are allowed`);
        }
        if (diskStart !== 0) throw new ZipError('Multi-disk (spanned or split) archives are not allowed');
        if (compressedSize === MAX_U32 || size === MAX_U32 || localOffset === MAX_U32) {
            throw new ZipError(`${label} needs ZIP64, which is not allowed in OEF 0.1`);
        }
        checkExtraField(view, pos + 46 + nameLen, extraLen, label);

        const problem = zipNameProblem(name);
        if (problem) throw new ZipError(`${label} has an unsafe name: it ${problem}`);
        if (names.has(name)) throw new ZipError(`Duplicate entry name "${name}"`);
        names.add(name);

        const isDirectory = name.endsWith('/');
        if (method === 0 && compressedSize !== size) {
            throw new ZipError(`${label} is stored but its compressed and uncompressed sizes differ`);
        }
        if (size > limits.maxEntrySize) {
            throw new ZipError(`${label} is ${size} bytes uncompressed, more than the limit of ${limits.maxEntrySize}`);
        }
        total += size;
        if (total > limits.maxTotalSize) {
            throw new ZipError(`Archive is more than ${limits.maxTotalSize} bytes uncompressed`);
        }
        if (size > limits.ratioCheckThreshold && size > Math.max(compressedSize, 1) * limits.maxCompressionRatio) {
            throw new ZipError(
                `${label} has an implausible compression ratio (${size} bytes from ${compressedSize}); refusing a possible zip bomb`,
            );
        }

        // Local header: must exist, agree with the central directory, and hold the data in bounds.
        if (localOffset + 30 > cdOffset) throw new ZipError(`${label} local header lies outside the archive (truncated?)`);
        if (view.getUint32(localOffset, true) !== SIG_LOCAL) throw new ZipError(`${label} has a bad local header signature`);
        const localFlags = view.getUint16(localOffset + 6, true);
        const localMethod = view.getUint16(localOffset + 8, true);
        const localNameLen = view.getUint16(localOffset + 26, true);
        const localExtraLen = view.getUint16(localOffset + 28, true);
        if (localFlags & (FLAG_ENCRYPTED | FLAG_STRONG_ENCRYPTION)) {
            throw new ZipError(`${label} is encrypted; OEF packages must not be encrypted`);
        }
        if (localMethod !== method) throw new ZipError(`${label}: local header and central directory disagree on the method`);
        if (localNameLen !== nameLen || !sameBytes(bytes.subarray(localOffset + 30, localOffset + 30 + localNameLen), nameBytes)) {
            throw new ZipError(`${label}: local header and central directory disagree on the name`);
        }
        const dataOffset = localOffset + 30 + localNameLen + localExtraLen;
        if (dataOffset + compressedSize > cdOffset) {
            throw new ZipError(`${label} data runs past the end of the archive (truncated?)`);
        }
        if (localExtraLen > 0) checkExtraField(view, localOffset + 30 + localNameLen, localExtraLen, label);

        entries.push({
            name,
            method,
            flags,
            crc32: crc,
            compressedSize,
            size,
            isDirectory,
            localHeaderOffset: localOffset,
            localExtraLength: localExtraLen,
            dataOffset,
        });
        pos = recordEnd;
    }

    // Entries must not share bytes (overlapping entries are a zip bomb technique).
    const byOffset = [...entries].sort((a, b) => a.localHeaderOffset - b.localHeaderOffset);
    for (let i = 1; i < byOffset.length; i++) {
        const prev = byOffset[i - 1]!;
        const cur = byOffset[i]!;
        if (prev.dataOffset + prev.compressedSize > cur.localHeaderOffset) {
            throw new ZipError(`Entries "${prev.name}" and "${cur.name}" overlap`);
        }
    }
    return entries;
}

/** Refuse ZIP64 and strong-encryption extra fields. */
function checkExtraField(view: DataView, start: number, length: number, label: string): void {
    let p = start;
    const end = start + length;
    while (p + 4 <= end) {
        const id = view.getUint16(p, true);
        const size = view.getUint16(p + 2, true);
        if (id === 0x0001) throw new ZipError(`${label} has a ZIP64 extra field; ZIP64 is not allowed in OEF 0.1`);
        if (id === 0x0017) throw new ZipError(`${label} has a strong encryption header; OEF packages must not be encrypted`);
        p += 4 + size;
    }
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
}
