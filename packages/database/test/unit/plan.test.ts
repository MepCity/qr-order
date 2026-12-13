import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  MIGRATIONS_DIR,
  MigrationError,
  checksumOf,
  normalizeSql,
  migrationFile,
  planMigrations,
  readMigrations,
  type AppliedMigration,
  type MigrationFile,
} from '../../src/index.js';

const file = (name: string, sql = 'SELECT 1;') => migrationFile(name, sql);
const applied = (f: MigrationFile): AppliedMigration => ({
  version: f.version,
  name: f.name,
  checksum: f.checksum,
});

describe('migration files', () => {
  it('accepts NNNN_snake_case names and records a SHA-256 checksum', () => {
    const f = file('0007_add_things.sql', 'CREATE TABLE t ();');
    expect(f).toMatchObject({ version: 7, name: '0007_add_things.sql' });
    expect(f.checksum).toMatch(/^[a-f0-9]{64}$/);
    expect(file('0007_add_things.sql', 'CREATE TABLE t ( );').checksum).not.toBe(f.checksum);
  });

  it.each(['7_x.sql', '0007-x.sql', '0007_X.sql', '0007_.sql', '0007_a__b.sql', '00007_a.sql'])(
    'refuses the name %s',
    (name) => expect(() => file(name)).toThrow(MigrationError),
  );

  it.each([
    'BEGIN;\nSELECT 1;',
    'SELECT 1;\nCOMMIT;',
    '  rollback ;',
    'START TRANSACTION;',
    'START\n  TRANSACTION ISOLATION LEVEL SERIALIZABLE;',
    'SELECT 1;\nEND;',
    'CREATE TABLE t ();\nCOMMIT AND CHAIN;',
    'SELECT 1; end',
    'ABORT;',
    'ROLLBACK AND CHAIN;',
    "PREPARE TRANSACTION 'x';",
    "COMMIT PREPARED 'x';",
    '/* setup */ commit /* done */;',
  ])('refuses transaction control %#', (sql) =>
    expect(() => file('0001_a.sql', sql)).toThrow(/transaction control/),
  );

  it.each([
    'VACUUM t;',
    'CREATE INDEX CONCURRENTLY i ON t (a);',
    'create unique index concurrently i on t (a);',
    'DROP INDEX CONCURRENTLY i;',
    'REINDEX TABLE CONCURRENTLY t;',
    "ALTER SYSTEM SET work_mem = '1MB';",
    'CREATE DATABASE x;',
  ])('refuses a command that cannot run in a transaction %#', (sql) =>
    expect(() => file('0001_a.sql', sql)).toThrow(/cannot run in a transaction/),
  );

  it.each([
    'SET ROLE qr_runtime;',
    'SET LOCAL ROLE x;',
    'RESET ROLE;',
    'SET SESSION AUTHORIZATION x;',
    "SELECT set_config('role', 'qr_runtime', false);",
    "SELECT pg_catalog.set_config ( E'ROLE', 'qr_runtime', true);",
    "SELECT set_config('session_authorization', 'x', false);",
    "DO $$ BEGIN PERFORM set_config('role', 'qr_runtime', false); END $$;",
    'CREATE FUNCTION f() RETURNS void LANGUAGE plpgsql AS $f$ BEGIN SET LOCAL ROLE x; END $f$;',
    'DO $a$ BEGIN EXECUTE $b$ RESET ROLE $b$; END $a$;',
  ])('refuses a role change %#', (sql) =>
    expect(() => file('0001_a.sql', sql)).toThrow(/role change/),
  );

  it.each([
    'SELECT pg_advisory_unlock_all();',
    'SELECT pg_catalog.pg_advisory_unlock(7301946224118017);',
    'SELECT pg_advisory_unlock_shared (1);',
    'DO $$ BEGIN PERFORM pg_advisory_unlock_all(); END $$;',
  ])('refuses releasing the migration lock %#', (sql) =>
    expect(() => file('0001_a.sql', sql)).toThrow(/release of the migration lock/),
  );

  it('reads a quote after an identifier ending in e as a standard string', () => {
    // `some_e'abc\'` is the identifier some_e and the string 'abc\': the COMMIT is a statement.
    expect(() => file('0001_a.sql', "SELECT some_e'abc\\'; COMMIT;")).toThrow(
      /transaction control/,
    );
    expect(() => file('0001_a.sql', "SELECT e'abc\\'; COMMIT;';")).not.toThrow();
  });

  it('allows the same names where they are data or other settings', () => {
    const sql = [
      "SELECT set_config('search_path', 'public', true);",
      "COMMENT ON TABLE t IS 'never SET ROLE or pg_advisory_unlock_all() here';",
      "-- SELECT set_config('role', 'x', false);",
      "DO $$ BEGIN RAISE NOTICE 'set_config(''role'', …)'; END $$;",
      'ALTER ROLE qr_runtime SET statement_timeout = 1000;',
    ].join('\n');
    expect(() => file('0001_a.sql', sql)).not.toThrow();
  });

  it('allows PL/pgSQL blocks, SQL-standard bodies and keywords inside strings or comments', () => {
    const sql = [
      'CREATE FUNCTION f() RETURNS void LANGUAGE plpgsql AS $$\nBEGIN\n  NULL;\nEND;\n$$;',
      'CREATE FUNCTION g() RETURNS void LANGUAGE plpgsql AS $body$ BEGIN COMMIT; END $body$;',
      'DO $$ BEGIN PERFORM 1; END $$;',
      'CREATE FUNCTION h() RETURNS int LANGUAGE sql BEGIN ATOMIC SELECT 1; SELECT 2; END;',
      "COMMENT ON TABLE t IS 'call COMMIT; then END;';",
      "SELECT E'it''s \\' COMMIT;';",
      '-- COMMIT;\n/* END; /* nested */ BEGIN; */ SELECT 1;',
      'SELECT $1::text;',
      'ROLLBACK TO SAVEPOINT s;',
      'SET LOCAL search_path = public;',
    ].join('\n');
    expect(() => file('0001_a.sql', sql)).not.toThrow();
  });

  it('hashes CRLF and BOM variants like the LF original, which keeps its checksum', () => {
    const lf = 'CREATE TABLE t (\n  a int\n);\n';
    const original = file('0001_a.sql', lf);
    expect(original.checksum).toBe(createHash('sha256').update(lf).digest('hex'));
    for (const variant of [
      lf.replaceAll('\n', '\r\n'),
      '\uFEFF' + lf,
      '\uFEFF' + lf.replaceAll('\n', '\r\n'),
    ])
      expect(file('0001_a.sql', variant).checksum).toBe(original.checksum);
    expect(normalizeSql('\uFEFFa\r\nb\nc')).toBe('a\nb\nc');
    expect(checksumOf('x\r\n')).toBe(checksumOf('x\n'));
  });

  it('refuses a lone CR instead of guessing what it meant', () => {
    // In a string literal a CR is data; turning it into LF would run different SQL.
    for (const raw of ['a\rb', "SELECT 'x\ry';\n", 'a\r\nb\rc', 'x\r'])
      expect(() => normalizeSql(raw)).toThrow(MigrationError);
    expect(() => file('0001_a.sql', 'SELECT 1;\r\nSELECT 2;\rSELECT 3;')).toThrow(
      /0001_a\.sql: line 2: a carriage return/,
    );
    expect(() => checksumOf('a\rb')).toThrow(MigrationError);
  });

  it('keeps the shipped baseline LF-only and BOM-free', async () => {
    for (const f of await readMigrations()) {
      const raw = await readFile(join(MIGRATIONS_DIR, f.name), 'utf8');
      expect(raw.includes('\r')).toBe(false);
      expect(raw.startsWith('\uFEFF')).toBe(false);
    }
  });

  it('pins LF line endings for every checkout through .gitattributes', async () => {
    const rules = (await readFile(join(MIGRATIONS_DIR, '../../../.gitattributes'), 'utf8'))
      .split('\n')
      .map((line) => line.trim().split(/\s+/).join(' '));
    for (const rule of [
      '* text=auto eol=lf',
      '*.sql text eol=lf',
      '*.webp binary',
      '*.woff2 binary',
    ])
      expect(rules).toContain(rule);
  });

  it('ships a well-formed, gap-free migration set', async () => {
    const files = await readMigrations();
    expect(files.length).toBeGreaterThan(0);
    expect(files.map((f) => f.version)).toEqual(files.map((_, i) => i + 1));
    expect(planMigrations(files, [])).toEqual(files);
  });
});

describe('readMigrations', () => {
  async function folder(names: string[], body: (dir: string) => Promise<void>) {
    const dir = await mkdtemp(join(tmpdir(), 'qr-migrations-'));
    try {
      for (const name of names) await writeFile(join(dir, name), 'SELECT 1;\n');
      await body(dir);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  it.each(['0002_b.SQL', '0002_b.sql.bak', '0002_B.sql', '0002-b.sql', 'notes.txt'])(
    'fails loudly on the stray file %s instead of skipping it',
    (stray) =>
      folder(['0001_a.sql', stray], (dir) =>
        expect(readMigrations(dir)).rejects.toThrow(MigrationError),
      ),
  );

  it('ignores dotfiles such as .DS_Store', () =>
    folder(['0001_a.sql', '.DS_Store'], async (dir) => {
      expect((await readMigrations(dir)).map((f) => f.name)).toEqual(['0001_a.sql']);
    }));
});

describe('planMigrations', () => {
  const [a, b, c] = [file('0001_a.sql'), file('0002_b.sql'), file('0003_c.sql')] as const;

  it('applies everything on an empty database and nothing on an up-to-date one', () => {
    expect(planMigrations([c, a, b], []).map((f) => f.name)).toEqual([a.name, b.name, c.name]);
    expect(planMigrations([a, b, c], [a, b, c].map(applied))).toEqual([]);
    expect(planMigrations([a, b, c], [a].map(applied))).toEqual([b, c]);
  });

  it('refuses a changed applied file', () => {
    const changed = file('0002_b.sql', 'SELECT 2;');
    expect(() => planMigrations([a, changed, c], [a, b].map(applied))).toThrow(
      /0002_b\.sql changed after it was applied/,
    );
  });

  it('refuses a missing or renamed applied file', () => {
    expect(() => planMigrations([a, c], [a, b].map(applied))).toThrow(/missing or renamed/);
    expect(() => planMigrations([a, file('0002_bee.sql'), c], [a, b].map(applied))).toThrow(
      /missing or renamed/,
    );
  });

  it('refuses a new file that sorts before the last applied one', () => {
    expect(() => planMigrations([a, b, c], [a, c].map(applied))).toThrow(/older than/);
  });

  it('refuses duplicate sequence numbers', () => {
    expect(() => planMigrations([a, file('0001_other.sql')], [])).toThrow(/share a sequence/);
  });
});
