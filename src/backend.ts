/**
 * An optional native implementation behind this package's functions.
 *
 * This package is a complete, dependency-free implementation of the format in
 * TypeScript, and stays one. A host that has the same codec compiled from the
 * Rust port in `../rust` (ThreadReady's engine does, as WebAssembly) can
 * install it here; each function then asks it first and runs its own
 * TypeScript when it answers `null`. Nothing is installed by default.
 */

/**
 * Run the named operation ("oef.readPackage", ...), or return null to decline.
 *
 * `wants`, when the implementation has it, says beforehand whether it would
 * take `op` now: a host that runs each operation on whichever implementation
 * is faster where it runs (ThreadReady's engine, by its policy) answers false
 * for an operation it leaves to the TypeScript, and this package then
 * prepares nothing for it (a document is not serialized for a call that
 * would decline). Without it, every operation is assumed wanted.
 */
export type OefCore = ((op: string, args?: unknown, blobs?: Uint8Array[]) => { json: unknown; blobs: Uint8Array[] } | null) & {
    wants?: (op: string) => boolean;
};

let installed: OefCore | null = null;

/** Install (or with `null` remove) a native implementation. */
export function setOefCore(core: OefCore | null): void {
  installed = core;
}

/** @internal Ask the installed implementation; `null` means "run the TypeScript". */
export function oefCore(op: string, args?: unknown, blobs?: Uint8Array[]): { json: unknown; blobs: Uint8Array[] } | null {
  return installed ? installed(op, args, blobs) : null;
}

/**
 * @internal Whether the installed implementation would take `op` now (see
 * `OefCore.wants`): asked before an input is prepared for it. The call itself
 * still decides (it may decline with `null`).
 */
export function oefCoreWants(op: string): boolean {
  return installed !== null && (installed.wants ? installed.wants(op) : true);
}
