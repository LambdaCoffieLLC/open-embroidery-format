/**
 * JSON Canonicalization Scheme (RFC 8785).
 *
 * RFC 8785 defines string and number serialisation as ECMAScript's
 * `JSON.stringify`, so in JavaScript the only work is sorting object members
 * by their UTF-16 code units (which is what the default `Array.prototype.sort`
 * does for strings) and refusing values JSON cannot carry.
 */

/** The canonical JSON text of `value`. Throws on non-finite numbers and on values JSON cannot represent. */
export function canonicalJson(value: unknown): string {
    return serialise(value, '$');
}

function serialise(value: unknown, path: string): string {
    if (value === null) return 'null';
    switch (typeof value) {
        case 'boolean':
            return value ? 'true' : 'false';
        case 'string':
            return JSON.stringify(value);
        case 'number':
            if (!Number.isFinite(value)) throw new Error(`canonicalJson: non-finite number at ${path}`);
            return JSON.stringify(value);
        case 'object': {
            if (Array.isArray(value)) {
                const items = value.map((item, i) =>
                    item === undefined || typeof item === 'function' || typeof item === 'symbol'
                        ? 'null'
                        : serialise(item, `${path}[${i}]`),
                );
                return `[${items.join(',')}]`;
            }
            if (ArrayBuffer.isView(value)) {
                throw new Error(`canonicalJson: binary data at ${path} is not JSON`);
            }
            const record = value as Record<string, unknown>;
            const keys = Object.keys(record)
                .filter((k) => {
                    const v = record[k];
                    return v !== undefined && typeof v !== 'function' && typeof v !== 'symbol';
                })
                .sort();
            const members = keys.map((k) => `${JSON.stringify(k)}:${serialise(record[k], `${path}.${k}`)}`);
            return `{${members.join(',')}}`;
        }
        default:
            throw new Error(`canonicalJson: ${typeof value} at ${path} is not JSON`);
    }
}

// ── Values a native implementation can be given (backend.ts) ─────────

/** @internal Whether a string has no unpaired surrogate. */
export function isWellFormed(text: string): boolean {
    if (!/[\ud800-\udfff]/.test(text)) return true;
    for (let i = 0; i < text.length; i++) {
        const c = text.charCodeAt(i);
        if (c >= 0xd800 && c <= 0xdbff) {
            const next = i + 1 < text.length ? text.charCodeAt(i + 1) : 0;
            if (next < 0xdc00 || next > 0xdfff) return false;
            i++;
        } else if (c >= 0xdc00 && c <= 0xdfff) {
            return false;
        }
    }
    return true;
}

/** Deepest nesting `isPlainJson` accepts: within what a native implementation reads. */
const MAX_PLAIN_DEPTH = 400;

/**
 * @internal Whether `value` is JSON as `JSON.parse` gives it, so that its
 * `JSON.stringify` text is the same value to a native implementation as the
 * live value is to this package: `null`, booleans, finite numbers, strings
 * without unpaired surrogates, arrays (no holes, no `undefined`) and plain
 * objects of these. Anything else (a `Date`, a typed array, a class instance,
 * a function, a BigInt, `NaN`) is for the TypeScript, which says what is wrong
 * with it.
 *
 * Members set to `undefined` are allowed unless `exact`: `JSON.stringify`
 * leaves them out, and the digests read them as absent. Where a member that
 * is there but `undefined` is not the same as one that is not (its place
 * among the others when it is assigned later, its name in `Object.keys`), ask
 * for `exact`.
 */
export function isPlainJson(value: unknown, depth = 0, exact = false): boolean {
    if (value === null) return true;
    switch (typeof value) {
        case 'boolean':
            return true;
        case 'number':
            return Number.isFinite(value);
        case 'string':
            return isWellFormed(value);
        case 'object':
            break;
        default:
            return false;
    }
    if (depth > MAX_PLAIN_DEPTH) return false;
    if (Array.isArray(value)) {
        for (let i = 0; i < value.length; i++) {
            const item: unknown = value[i];
            if (typeof item === 'number') {
                if (!Number.isFinite(item)) return false;
            } else if (!isPlainJson(item, depth + 1, exact)) {
                return false;
            }
        }
        return true;
    }
    const proto: unknown = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) return false;
    const record = value as Record<string, unknown>;
    for (const key of Object.keys(record)) {
        const member = record[key];
        if (member === undefined) {
            if (exact) return false;
            continue;
        }
        if (!isWellFormed(key) || !isPlainJson(member, depth + 1, exact)) return false;
    }
    return true;
}
