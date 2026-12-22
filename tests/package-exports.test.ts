/**
 * The package's `exports`: TypeScript takes the first condition that matches,
 * so `types` comes first in each condition object, and `default` comes last,
 * for a resolver that asks for neither `import` nor `types` (a CommonJS
 * `require` of the ES module, a bundler's own condition set).
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
    exports: Record<string, string | Record<string, string>>;
};
const conditions = Object.entries(pkg.exports).filter((e): e is [string, Record<string, string>] => typeof e[1] === 'object');

describe('package.json exports', () => {
    it('has condition objects to check', () => {
        expect(conditions.length).toBeGreaterThan(0);
    });

    it.each(conditions)('%s lists types first and default last', (_path, entry) => {
        const keys = Object.keys(entry);
        expect(keys[0]).toBe('types');
        expect(keys.at(-1)).toBe('default');
        expect(entry.default).toBe(entry.import);
    });

    it('resolves through require as well as import', () => {
        const require = createRequire(import.meta.url);
        expect(require.resolve('@threadready/oef')).toMatch(/dist[\\/]index\.js$/);
    });
});
