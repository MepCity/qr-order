import { describe, expect, it } from 'vitest';
import {
  MigrationError,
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

  it.each(['BEGIN;\nSELECT 1;', 'SELECT 1;\nCOMMIT;', '  rollback ;', 'START TRANSACTION;'])(
    'refuses transaction control %#',
    (sql) => expect(() => file('0001_a.sql', sql)).toThrow(/transactions/),
  );

  it('allows PL/pgSQL blocks', () => {
    const sql =
      'CREATE FUNCTION f() RETURNS void LANGUAGE plpgsql AS $$\nBEGIN\n  NULL;\nEND;\n$$;';
    expect(() => file('0001_a.sql', sql)).not.toThrow();
  });

  it('ships a well-formed, gap-free migration set', async () => {
    const files = await readMigrations();
    expect(files.length).toBeGreaterThan(0);
    expect(files.map((f) => f.version)).toEqual(files.map((_, i) => i + 1));
    expect(planMigrations(files, [])).toEqual(files);
  });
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
