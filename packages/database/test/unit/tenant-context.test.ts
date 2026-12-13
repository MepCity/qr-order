import { globSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const repo = fileURLToPath(new URL('../../../../', import.meta.url));

/**
 * The tenant context is set by exactly one helper per side: scopeToTenantOf in
 * apps/api/src/database.ts (guest API) and withTenant in packages/database/src/tenant-context.ts
 * (owner tooling). Every other way to set it is refused here, repo-wide, for application code:
 * set_config (also split over lines), `SET [LOCAL|SESSION] qr.tenant`, the GUC name in any form,
 * connection-level options (`options:` on a Pool or Client config, `?options=` in a URL,
 * PGOPTIONS in the environment). Tests are exempt: they set the context on purpose to probe RLS.
 * ESLint (eslint.config.mjs) enforces the same on string literals while editing.
 */
const FORBIDDEN: readonly [string, RegExp][] = [
  ['set_config call', /set_config/i],
  ['tenant GUC name', /qr\s*\.\s*tenant/i],
  ['PGOPTIONS', /PGOPTIONS/i],
  ['connection options string', /\boptions\s*:\s*['"`]/],
  // Any `options` property (shorthand or variable) in a pg Pool or Client config literal.
  [
    'connection options property',
    /new\s+(?:\w+\.)?(?:Pool|Client)\s*\(\s*\{[^}]*[{,]\s*options\s*[:,}]/,
  ],
  ['options in a connection URL', /[?&]options=/i],
];

const HELPERS = ['apps/api/src/database.ts', 'packages/database/src/tenant-context.ts'];
/** Names set_config only to refuse it in migration files; it must not mention the GUC. */
const SCANNER = 'packages/database/src/migrations/sql-scan.ts';

function applicationFiles(): string[] {
  return globSync(
    [
      'apps/*/**/*.{ts,tsx,mts,cts,js,mjs,cjs}',
      'packages/*/**/*.{ts,tsx,mts,js,mjs}',
      'scripts/**/*.{js,mjs,ts}',
    ],
    {
      cwd: repo,
      exclude: (path) =>
        /(^|\/)(node_modules|dist|\.next|\.local|test|e2e|test-results|playwright-report)$/.test(
          path,
        ) || /\.test\.[cm]?[jt]sx?$/.test(path),
    },
  ).sort();
}

function violations(text: string): string[] {
  return FORBIDDEN.filter(([, pattern]) => pattern.test(text)).map(([name]) => name);
}

describe('tenant context guard', () => {
  it('scans application code of every app and package', () => {
    const files = applicationFiles();
    for (const expected of [
      ...HELPERS,
      'apps/worker/src/cleanup.ts',
      'apps/storefront/src/proxy.ts',
      'packages/sample-data/src/seed.ts',
      'scripts/lab.mjs',
    ])
      expect(files).toContain(expected);
    expect(files.some((file) => /\/(test|e2e|node_modules|dist)\//.test(file))).toBe(false);
  });

  it('finds tenant context writes only in the two helpers', () => {
    const hits = applicationFiles().flatMap((file) => {
      const found = violations(readFileSync(join(repo, file), 'utf8'));
      return found.length ? [file + ': ' + found.join(', ')] : [];
    });
    expect(hits.sort()).toEqual(
      [
        ...HELPERS.map((file) => file + ': set_config call, tenant GUC name'),
        SCANNER + ': set_config call',
      ].sort(),
    );
    const database = readFileSync(join(repo, HELPERS[0] ?? ''), 'utf8');
    const helper = database.slice(database.indexOf('async function scopeToTenantOf'));
    expect(violations(helper.slice(0, helper.indexOf('\n}\n')))).toContain('set_config call');
  });

  it.each([
    "client.query(`SELECT set_config(\n  'qr.tenant', $1, true)`)",
    "client.query('SELECT set_config' + '(' + name)",
    'await db.query("SET qr.tenant = \'x\'")',
    "await db.query('set local  QR.Tenant to $1')",
    "new Pool({ connectionString, options: '-c search_path=x' })",
    'new pg.Pool({ connectionString, options })',
    'new Client({\n  connectionString: url,\n  options: sessionOptions,\n})',
    'new Client({ options: `-c ${guc}=${tenant}` })',
    "spawn('psql', [], { env: { ...process.env, PGOPTIONS: '-c x=y' } })",
    "const url = 'postgresql://u@h/db?options=-c%20x%3Dy'",
  ])('recognises %s', (source) => {
    expect(violations(source)).not.toEqual([]);
  });

  it.each([
    'export async function migrate(options: MigrateOptions) {}',
    'function run(options: CleanupOptions = {}) {}',
    "client.query('SELECT current_setting($1)', [name])",
    'new pg.Client({ connectionString: options.connectionString })',
  ])('leaves ordinary code alone: %s', (source) => {
    expect(violations(source)).toEqual([]);
  });
});
