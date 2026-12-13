import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const repo = fileURLToPath(new URL('../../../../', import.meta.url));
// Owner tooling: this package and the sample data. The guest API has its own test.
const sourceDirs = ['packages/database/src', 'packages/sample-data/src'].map((dir) =>
  join(repo, dir),
);

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return /\.(ts|mts|js|mjs)$/.test(entry.name) ? [path] : [];
  });
}

const tenantWrite = /set_config\s*\(|\bset\s+(local\s+|session\s+)?"?qr\.tenant\b/i;

it('sets the tenant context for owner tooling in exactly one helper', () => {
  const hits = sourceDirs.flatMap(sources).flatMap((file) =>
    readFileSync(file, 'utf8')
      .split('\n')
      .flatMap((line, index) =>
        tenantWrite.test(line) ? [`${relative(repo, file)}:${index + 1}`] : [],
      ),
  );
  expect(hits).toHaveLength(1);
  expect(hits[0]).toMatch(/^packages\/database\/src\/tenant-context\.ts:\d+$/);
});
