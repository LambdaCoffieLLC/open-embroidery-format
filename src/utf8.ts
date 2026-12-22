/**
 * UTF-8 encode and decode without relying on `TextEncoder`/`TextDecoder`
 * typings, so the package needs no DOM or Node library types.
 */

/**
 * Encode a string as UTF-8. Lone surrogates become U+FFFD.
 *
 * Two passes, the length first, so the bytes are written once into a Uint8Array of the exact size
 * (outside the JavaScript heap). A `number[]` took 8 heap bytes a byte and was copied whole as it
 * grew: 34 MB in one allocation for one font's design part. In a Node worker with a heap limit, one
 * allocation larger than the heap's room plus 16 MB aborts the whole process on Linux (2026-12-10).
 */
export function utf8Encode(text: string): Uint8Array {
    let length = 0;
    forEachCodePoint(text, (cp) => {
        length += cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4;
    });
    const out = new Uint8Array(length);
    let o = 0;
    forEachCodePoint(text, (cp) => {
        if (cp < 0x80) out[o++] = cp;
        else if (cp < 0x800) {
            out[o++] = 0xc0 | (cp >> 6);
            out[o++] = 0x80 | (cp & 0x3f);
        } else if (cp < 0x10000) {
            out[o++] = 0xe0 | (cp >> 12);
            out[o++] = 0x80 | ((cp >> 6) & 0x3f);
            out[o++] = 0x80 | (cp & 0x3f);
        } else {
            out[o++] = 0xf0 | (cp >> 18);
            out[o++] = 0x80 | ((cp >> 12) & 0x3f);
            out[o++] = 0x80 | ((cp >> 6) & 0x3f);
            out[o++] = 0x80 | (cp & 0x3f);
        }
    });
    return out;
}

/** Each code point of `text`, a lone surrogate as U+FFFD. */
function forEachCodePoint(text: string, each: (cp: number) => void): void {
    for (let i = 0; i < text.length; i++) {
        let cp = text.charCodeAt(i);
        if (cp >= 0xd800 && cp <= 0xdbff) {
            const next = i + 1 < text.length ? text.charCodeAt(i + 1) : 0;
            if (next >= 0xdc00 && next <= 0xdfff) {
                cp = 0x10000 + ((cp - 0xd800) << 10) + (next - 0xdc00);
                i++;
            } else {
                cp = 0xfffd;
            }
        } else if (cp >= 0xdc00 && cp <= 0xdfff) {
            cp = 0xfffd;
        }
        each(cp);
    }
}

/**
 * Decode UTF-8. Throws on malformed input when `strict` (the default):
 * OEF requires well-formed UTF-8 JSON parts (SPEC.md §2.3). When not strict,
 * malformed sequences become U+FFFD.
 */
export function utf8Decode(bytes: Uint8Array, strict = true): string {
    const parts: string[] = [];
    const units: number[] = [];
    const push = (cp: number): void => {
        if (cp >= 0x10000) {
            const v = cp - 0x10000;
            units.push(0xd800 + (v >> 10), 0xdc00 + (v & 0x3ff));
        } else {
            units.push(cp);
        }
        if (units.length >= 8192) {
            parts.push(String.fromCharCode(...units));
            units.length = 0;
        }
    };
    let i = 0;
    while (i < bytes.length) {
        const b0 = bytes[i]!;
        let need: number;
        let cp: number;
        if (b0 < 0x80) { push(b0); i++; continue; }
        else if (b0 >= 0xc2 && b0 <= 0xdf) { need = 1; cp = b0 & 0x1f; }
        else if (b0 >= 0xe0 && b0 <= 0xef) { need = 2; cp = b0 & 0x0f; }
        else if (b0 >= 0xf0 && b0 <= 0xf4) { need = 3; cp = b0 & 0x07; }
        else { need = -1; cp = 0; }
        let ok = need > 0;
        for (let k = 1; ok && k <= need; k++) {
            const b = bytes[i + k];
            if (b === undefined || (b & 0xc0) !== 0x80) ok = false;
            else cp = (cp << 6) | (b & 0x3f);
        }
        if (ok) {
            const min = need === 1 ? 0x80 : need === 2 ? 0x800 : 0x10000;
            if (cp < min || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) ok = false;
        }
        if (!ok) {
            if (strict) throw new Error(`Malformed UTF-8 at byte ${i}`);
            push(0xfffd);
            i++;
            continue;
        }
        push(cp);
        i += need + 1;
    }
    parts.push(String.fromCharCode(...units));
    return parts.join('');
}

// ── JSON text for a native implementation (backend.ts) ───────────────

interface TextCodecs {
    TextEncoder?: new () => { encode(text: string): Uint8Array };
    TextDecoder?: new () => { decode(bytes: Uint8Array): string };
}

/** @internal UTF-8 of text with no lone surrogate (JSON text), by the host's own encoder where it has one. */
export function encodeText(text: string): Uint8Array {
    const Encoder = (globalThis as TextCodecs).TextEncoder;
    return Encoder ? new Encoder().encode(text) : utf8Encode(text);
}

/** @internal The text of well-formed UTF-8, by the host's own decoder where it has one. */
export function decodeText(bytes: Uint8Array): string {
    const Decoder = (globalThis as TextCodecs).TextDecoder;
    return Decoder ? new Decoder().decode(bytes) : utf8Decode(bytes, false);
}
