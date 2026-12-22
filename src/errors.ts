import { oefCore } from './backend.js';

/** Raised when a package cannot be read or written. */
export class OefError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'OefError';
    }
}

/** @internal What an operation of a native implementation answered (see `coreResult`). */
export interface CoreResult {
    json: Record<string, unknown>;
    blobs: Uint8Array[];
}

/** @internal The error an operation reported, as the class the TypeScript throws. */
export function coreError(
    error: { name?: unknown; message?: unknown },
    classes?: Record<string, (message: string) => Error>,
): Error {
    const name = String(error.name);
    const message = String(error.message);
    const make = classes?.[name];
    if (make) return make(message);
    if (name === 'OefError') return new OefError(message);
    if (name === 'RangeError') return new RangeError(message);
    return new Error(message);
}

/**
 * The most bytes given to a native implementation in one call (256 MiB). One
 * compiled to WebAssembly has a 32-bit memory of its own, and the bytes are
 * copied into it: more than this is left to the TypeScript.
 */
const CORE_MAX_BYTES = 0x10000000;

/** @internal Whether `blobs` are few enough bytes to give to a native implementation. */
export function coreTakes(blobs: readonly Uint8Array[] | undefined): boolean {
    let total = 0;
    for (const blob of blobs ?? []) total += blob.byteLength;
    return total <= CORE_MAX_BYTES;
}

/**
 * @internal Ask the native implementation a host installed (backend.ts) to
 * run `op`. `null` means "run the TypeScript": nothing is installed, the
 * input is larger than it is given (`coreTakes`), or it declined (an answer
 * only JavaScript can give, such as an engine's own TypeError). An error it
 * reports is what the TypeScript would have thrown, and is thrown here as the
 * same class: `Error`, `RangeError`, `OefError`, or one of `classes` by name.
 */
export function coreResult(
    op: string,
    args?: unknown,
    blobs?: Uint8Array[],
    classes?: Record<string, (message: string) => Error>,
): CoreResult | null {
    if (!coreTakes(blobs)) return null;
    const result = oefCore(op, args, blobs);
    if (!result) return null;
    const json = result.json as Record<string, unknown> | null;
    if (json === null || typeof json !== 'object' || json.declined !== undefined) return null;
    if (json.error) throw coreError(json.error as { name?: unknown; message?: unknown }, classes);
    return { json, blobs: result.blobs };
}

/** @internal A number as an operation's argument: JSON has no Infinity or NaN, so those go as text. */
export function coreNumber(value: number): number | string {
    return Number.isFinite(value) ? value : String(value);
}
