import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import type { OefDesignDocument, OefFontDocument, OefMetadata } from '../../src/index.js';

const root = fileURLToPath(new URL('../../', import.meta.url));

export function loadJson<T = unknown>(relative: string): T {
    return JSON.parse(readFileSync(root + relative, 'utf8')) as T;
}

export const exampleDesign = (): OefDesignDocument => loadJson('examples/design/design.json');
export const exampleDesignMetadata = (): OefMetadata => loadJson('examples/design/metadata.json');
export const exampleFont = (): OefFontDocument => loadJson('examples/font/font.json');
export const exampleFontMetadata = (): OefMetadata => loadJson('examples/font/metadata.json');

export const FIXED_DATES = { created: '2026-11-04T18:30:00Z', modified: '2026-11-05T09:15:42Z' } as const;
export const TEST_GENERATOR = { name: 'oef tests', version: '0.0.0' };

export const packageRoot = root;
