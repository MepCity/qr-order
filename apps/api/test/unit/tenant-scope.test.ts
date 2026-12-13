import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const root = fileURLToPath(new URL('../../', import.meta.url));
const sourceDirs = ['src', '../../packages/domain/src'].map((dir) => join(root, dir));

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return /\.(ts|mts|js|mjs)$/.test(entry.name) ? [path] : [];
  });
}

// Matches any way application code could set the tenant context.
const tenantWrite = /set_config\s*\(|\bset\s+(local\s+|session\s+)?"?qr\.tenant\b/i;

it('sets the tenant context in exactly one helper', () => {
  const hits = sourceDirs.flatMap(sources).flatMap((file) =>
    readFileSync(file, 'utf8')
      .split('\n')
      .flatMap((line, index) =>
        tenantWrite.test(line) ? [`${relative(root, file)}:${index + 1}`] : [],
      ),
  );
  expect(hits).toHaveLength(1);
  expect(hits[0]).toMatch(/^src\/database\.ts:\d+$/);
  const database = readFileSync(join(root, 'src/database.ts'), 'utf8');
  const helper = database.slice(database.indexOf('async function scopeToTenantOf'));
  expect(helper.slice(0, helper.indexOf('\n}\n'))).toMatch(tenantWrite);
});
