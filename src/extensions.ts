/** Extension namespaces (SPEC.md §7). */

import type { OefBinaryPart, OefMetadata } from './types.js';

const NAMESPACE = /^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)+$/;

/** Whether `ns` is a namespace (SPEC.md §7.1): two or more dot-separated segments of lower-case ASCII letters, digits and hyphens, each starting with a letter. */
export function isValidNamespace(ns: unknown): ns is string {
    return typeof ns === 'string' && NAMESPACE.test(ns);
}

/** The namespace of a part stored under `extensions/<namespace>/`, if it is one. */
export function namespaceFromPath(path: string): string | undefined {
    const m = /^extensions\/([^/]+)\/./.exec(path);
    return m ? m[1] : undefined;
}

/**
 * Every extension namespace in a package: the keys of each `extensions`
 * member anywhere in the document and the metadata (without looking inside
 * extension data itself), and the namespaces of extension parts. Sorted and
 * unique.
 */
export function collectExtensionsUsed(pkg: {
    document: unknown;
    metadata: OefMetadata | unknown;
    parts: readonly Pick<OefBinaryPart, 'path' | 'role' | 'namespace'>[];
}): string[] {
    const found = new Set<string>();
    const stack: unknown[] = [pkg.document, pkg.metadata];
    while (stack.length > 0) {
        const value = stack.pop();
        if (Array.isArray(value)) {
            for (const item of value) if (item !== null && typeof item === 'object') stack.push(item);
        } else if (value !== null && typeof value === 'object' && !ArrayBuffer.isView(value)) {
            for (const [key, member] of Object.entries(value as Record<string, unknown>)) {
                if (key === 'extensions' && member !== null && typeof member === 'object' && !Array.isArray(member)) {
                    for (const ns of Object.keys(member)) found.add(ns);
                } else if (member !== null && typeof member === 'object') {
                    stack.push(member);
                }
            }
        }
    }
    for (const part of pkg.parts) {
        const ns = part.namespace ?? (part.role === 'extension' ? namespaceFromPath(part.path) : undefined);
        if (ns) found.add(ns);
    }
    return [...found].sort();
}

/**
 * The namespaces a package requires a reader to understand to sew it as
 * intended (`manifest.extensionsRequired`, SPEC.md §2.4): its strings,
 * unique, in order. Empty when the member is absent.
 */
export function requiredExtensions(manifest: { extensionsRequired?: unknown } | null | undefined): string[] {
    const list = manifest?.extensionsRequired;
    if (!Array.isArray(list)) return [];
    return [...new Set(list.filter((ns): ns is string => typeof ns === 'string'))];
}

/**
 * The namespaces in `manifest.extensionsRequired` that are not in
 * `understood`. A reader that does not understand one MUST NOT present its
 * own stitch generation for the package as faithful; it MAY still display or
 * sew cached stitches (SPEC.md §2.4). Empty when the reader can sew the
 * package as intended.
 */
export function unsupportedRequiredExtensions(
    manifest: { extensionsRequired?: unknown } | null | undefined,
    understood: Iterable<string>,
): string[] {
    const known = new Set(understood);
    return requiredExtensions(manifest).filter((ns) => !known.has(ns));
}
