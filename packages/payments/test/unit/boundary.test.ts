import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { HOOK_PROFILES } from '../../src/index.js';
import { SimulatorAdapter } from '../../src/service.js';

/**
 * The opening half of @qr/payments (private keys, adapters, the simulator) stays out of the API,
 * the panel and the storefront: the same rule as eslint.config.mjs (paymentsServiceOnly), checked
 * here over the files themselves, whatever the import spelling.
 */
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const src = resolve(root, 'packages/payments/src');
const SKIP = new Set(['node_modules', 'dist', '.next', 'out', 'test-results', 'playwright-report']);

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    if (SKIP.has(name)) return [];
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return files(path);
    return /\.(m?[jt]sx?|cjs)$/.test(name) ? [path] : [];
  });
}

const FORBIDDEN = [
  /@qr\/payments\/(service|simulator)/,
  /packages\/payments\/(src|dist)/,
  /payments\/(src|dist)\/(open|service|simulator)/,
];

/** The relative imports of a source file of the package, resolved to source paths. */
function importsOf(file: string): string[] {
  const text = readFileSync(file, 'utf8');
  return [...text.matchAll(/from '(\.[^']+)'/g)].map((m) =>
    resolve(dirname(file), (m[1] ?? '').replace(/\.js$/, '.ts')),
  );
}

describe('package boundary', () => {
  it.each(['apps/api', 'apps/panel', 'apps/storefront'])(
    '%s never imports the service or simulator half',
    (app) => {
      const offending = files(resolve(root, app)).filter((file) =>
        FORBIDDEN.some((pattern) => pattern.test(readFileSync(file, 'utf8'))),
      );
      expect(offending).toEqual([]);
    },
  );

  it('keeps open, the adapters and the simulator out of the main entry', () => {
    const seen = new Set<string>();
    const walk = (file: string) => {
      if (seen.has(file)) return;
      seen.add(file);
      for (const next of importsOf(file)) walk(next);
    };
    walk(join(src, 'index.ts'));
    const reached = [...seen].map((file) => file.slice(src.length + 1)).sort();
    expect(reached).not.toContain('open.ts');
    expect(reached).not.toContain('service.ts');
    // The simulator's descriptor (plain data, pure functions) is the one file of its folder the
    // main entry may reach (PROVIDER_DESCRIPTORS); its server, engine and adapter never.
    expect(reached.filter((file) => file.startsWith('simulator'))).toEqual([
      'simulator/descriptor.ts',
    ]);
    expect(reached.filter((file) => file.includes('http-client'))).toEqual([]);
  });

  it('exports the halves only by their subpaths', () => {
    const manifest = JSON.parse(
      readFileSync(resolve(root, 'packages/payments/package.json'), 'utf8'),
    ) as { exports: Record<string, unknown> };
    expect(Object.keys(manifest.exports).sort()).toEqual(['.', './service', './simulator']);
  });

  it('answers notifications as the adapter does (the API has only the profile)', () => {
    const adapter = new SimulatorAdapter({ origin: 'http://127.0.0.1:9' });
    expect(adapter.acknowledge()).toEqual(HOOK_PROFILES[adapter.provider]?.reply);
    expect(HOOK_PROFILES[adapter.provider]).toBeDefined();
  });
});
