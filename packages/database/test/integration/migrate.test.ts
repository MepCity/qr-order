import { cp, mkdtemp, readdir, rm, writeFile, appendFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { MIGRATIONS_DIR, MigrationError, migrate, readMigrations } from '../../src/index.js';
import { connect, scratchDatabase, type Scratch } from './support.js';

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step();
});

async function fresh(): Promise<Scratch> {
  const db = await scratchDatabase();
  cleanup.push(() => db.drop());
  return db;
}

/** A private copy of the real migrations that a test may tamper with. */
async function copyOfMigrations(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'qr-migrations-'));
  cleanup.push(() => rm(dir, { recursive: true, force: true }));
  await cp(MIGRATIONS_DIR, dir, { recursive: true });
  return dir;
}

async function recorded(url: string) {
  const client = await connect(url);
  try {
    const { rows } = await client.query<{ name: string; checksum: string; applied_by: string }>(
      'SELECT name, checksum, applied_by FROM schema_migrations ORDER BY version',
    );
    return rows;
  } finally {
    await client.end();
  }
}

describe('migration runner', () => {
  it('applies every file to an empty database, then does nothing on a second run', async () => {
    const db = await fresh();
    const files = await readMigrations();
    const first = await migrate({ connectionString: db.owner });
    expect(first).toEqual({ applied: files.map((f) => f.name), alreadyApplied: 0 });
    const rows = await recorded(db.owner);
    expect(rows).toEqual(
      files.map((f) => ({ name: f.name, checksum: f.checksum, applied_by: 'qr_owner' })),
    );
    const second = await migrate({ connectionString: db.owner });
    expect(second).toEqual({ applied: [], alreadyApplied: files.length });
    expect(await recorded(db.owner)).toEqual(rows);
  });

  it('refuses a changed applied file before running anything', async () => {
    const db = await fresh();
    const dir = await copyOfMigrations();
    await migrate({ connectionString: db.owner, directory: dir });
    const [first] = (await readdir(dir)).sort();
    await appendFile(join(dir, first!), '\n-- edited after release\n');
    await writeFile(join(dir, '9999_later.sql'), 'CREATE TABLE should_not_exist (id int);');
    await expect(migrate({ connectionString: db.owner, directory: dir })).rejects.toThrow(
      new MigrationError(`${first} changed after it was applied; add a new migration`),
    );
    const client = await connect(db.owner);
    try {
      expect((await client.query("SELECT to_regclass('should_not_exist') AS t")).rows[0].t).toBe(
        null,
      );
    } finally {
      await client.end();
    }
  });

  it('rolls back a failing file completely and resumes after it is fixed', async () => {
    const db = await fresh();
    const dir = await copyOfMigrations();
    await migrate({ connectionString: db.owner, directory: dir });
    const broken = join(dir, '9000_broken.sql');
    await writeFile(broken, 'CREATE TABLE half_done (id int);\nSELECT no_such_function();');
    await expect(migrate({ connectionString: db.owner, directory: dir })).rejects.toThrow(
      /9000_broken\.sql failed/,
    );
    const client = await connect(db.owner);
    try {
      expect((await client.query("SELECT to_regclass('half_done') AS t")).rows[0].t).toBe(null);
      await writeFile(broken, 'CREATE TABLE half_done (id int);');
      expect((await migrate({ connectionString: db.owner, directory: dir })).applied).toEqual([
        '9000_broken.sql',
      ]);
      expect((await client.query("SELECT to_regclass('half_done') AS t")).rows[0].t).toBe(
        'half_done',
      );
    } finally {
      await client.end();
    }
  });

  it('lets concurrent runners apply each file exactly once', async () => {
    const db = await fresh();
    const files = await readMigrations();
    const results = await Promise.all(
      Array.from({ length: 4 }, () => migrate({ connectionString: db.owner })),
    );
    const applied = results.flatMap((r) => r.applied).sort();
    expect(applied).toEqual(files.map((f) => f.name).sort());
    expect(results.filter((r) => r.applied.length > 0)).toHaveLength(1);
    expect(await recorded(db.owner)).toHaveLength(files.length);
  });

  it('refuses to run as a superuser so every object stays owned by qr_owner', async () => {
    const db = await fresh();
    await expect(migrate({ connectionString: db.superuser })).rejects.toThrow(/not as a superuser/);
  });
});
