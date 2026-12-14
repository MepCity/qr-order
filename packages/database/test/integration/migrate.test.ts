import { cp, mkdtemp, readdir, rm, writeFile, appendFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MIGRATIONS_DIR, MigrationError, migrate, readMigrations } from '../../src/index.js';
import { connect, holdMigrationWindow, scratchDatabase, type Scratch } from './support.js';

const cleanup: (() => Promise<void>)[] = [];
// Migrations hand functions to the definer roles, which qr_owner may only do in the window.
let closeWindow: () => Promise<void> = async () => {};
beforeEach(async () => {
  closeWindow = await holdMigrationWindow();
});
afterEach(async () => {
  try {
    for (const step of cleanup.splice(0).reverse()) await step();
  } finally {
    await closeWindow();
  }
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

  it('gives each file its own lock timeout instead of queueing behind a long lock', async () => {
    const db = await fresh();
    const dir = await copyOfMigrations();
    await migrate({ connectionString: db.owner, directory: dir });
    await writeFile(join(dir, '9000_wait.sql'), 'ALTER TABLE schema_migrations ADD COLUMN x int;');
    const holder = await connect(db.owner);
    try {
      await holder.query('BEGIN');
      await holder.query('LOCK TABLE schema_migrations IN ACCESS SHARE MODE');
      const started = Date.now();
      await expect(
        migrate({ connectionString: db.owner, directory: dir, lockTimeoutMs: 200 }),
      ).rejects.toThrow(/9000_wait\.sql failed: canceling statement due to lock timeout/);
      expect(Date.now() - started).toBeLessThan(5000);
    } finally {
      await holder.query('ROLLBACK');
      await holder.end();
    }
  });

  it('cancels a file that runs past its statement timeout', async () => {
    const db = await fresh();
    const dir = await copyOfMigrations();
    await migrate({ connectionString: db.owner, directory: dir });
    await writeFile(join(dir, '9000_slow.sql'), 'SELECT pg_sleep(5);');
    await expect(
      migrate({ connectionString: db.owner, directory: dir, statementTimeoutMs: 150 }),
    ).rejects.toThrow(/9000_slow\.sql failed: canceling statement due to statement timeout/);
    expect((await recorded(db.owner)).map((r) => r.name)).not.toContain('9000_slow.sql');
  });

  it('resets session settings a file changed before the next file runs', async () => {
    const db = await fresh();
    const dir = await copyOfMigrations();
    // A plain SET outlives its transaction: without RESET ALL the next file would create its
    // table in pg_catalog (and fail) and inherit work_mem. The runner's own bookkeeping must not
    // depend on search_path either: 9000's record is written while pg_catalog is first.
    await writeFile(join(dir, '9000_set.sql'), 'SET search_path = pg_catalog;\nSET work_mem = 64;');
    await writeFile(
      join(dir, '9001_create.sql'),
      `DO $$ BEGIN
         IF current_setting('work_mem') = '64kB' THEN RAISE EXCEPTION 'work_mem leaked'; END IF;
       END $$;
       CREATE TABLE reset_probe (id int);`,
    );
    expect((await migrate({ connectionString: db.owner, directory: dir })).applied).toContain(
      '9001_create.sql',
    );
    const client = await connect(db.owner);
    try {
      expect((await client.query("SELECT to_regclass('public.reset_probe') AS t")).rows[0].t).toBe(
        'reset_probe',
      );
    } finally {
      await client.end();
    }
  });

  it('refuses transaction control and stray files before touching the database', async () => {
    const db = await fresh();
    for (const [name, sql] of [
      ['9000_end.sql', 'CREATE TABLE should_not_exist (id int);\nEND;'],
      ['9000_chain.sql', 'CREATE TABLE should_not_exist (id int);\nCOMMIT AND CHAIN;'],
      ['9000_case.SQL', 'CREATE TABLE should_not_exist (id int);'],
    ] as const) {
      const dir = await copyOfMigrations();
      await writeFile(join(dir, name), sql);
      await expect(migrate({ connectionString: db.owner, directory: dir })).rejects.toThrow(
        MigrationError,
      );
    }
    const client = await connect(db.owner);
    try {
      expect((await client.query("SELECT to_regclass('schema_migrations') AS t")).rows[0].t).toBe(
        null,
      );
    } finally {
      await client.end();
    }
  });

  it('rolls back a file that changes the role or drops the lock in a way the scanner cannot see', async () => {
    const db = await fresh();
    await migrate({ connectionString: db.owner });
    for (const [name, sql, message] of [
      [
        '9000_role.sql',
        "CREATE TABLE leaked (id int);\nDO $$ BEGIN EXECUTE 'SET ROLE ' || 'qr_directory'; END $$;",
        /changed the role/,
      ],
      [
        '9000_unlock.sql',
        "CREATE TABLE leaked (id int);\nDO $$ BEGIN EXECUTE 'SELECT pg_advisory_' || 'unlock_all()'; END $$;",
        /released the migration lock/,
      ],
    ] as const) {
      const dir = await copyOfMigrations();
      await writeFile(join(dir, name), sql);
      await expect(migrate({ connectionString: db.owner, directory: dir })).rejects.toThrow(
        message,
      );
      const client = await connect(db.owner);
      try {
        expect((await client.query("SELECT to_regclass('public.leaked') AS t")).rows[0].t).toBe(
          null,
        );
      } finally {
        await client.end();
      }
    }
    expect((await recorded(db.owner)).map((r) => r.name)).not.toContain('9000_role.sql');
  });

  it('refuses to run as a superuser so every object stays owned by qr_owner', async () => {
    const db = await fresh();
    await expect(migrate({ connectionString: db.superuser })).rejects.toThrow(/not as a superuser/);
  });
});
