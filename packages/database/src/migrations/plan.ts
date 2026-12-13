import { createHash } from 'node:crypto';

/** `NNNN_name.sql`: a four-digit sequence number and a snake_case name. */
export const MIGRATION_FILE = /^(\d{4})_([a-z0-9]+(?:_[a-z0-9]+)*)\.sql$/;

export interface MigrationFile {
  readonly version: number;
  readonly name: string;
  readonly checksum: string;
  readonly sql: string;
}

export interface AppliedMigration {
  readonly version: number;
  readonly name: string;
  readonly checksum: string;
}

export class MigrationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MigrationError';
  }
}

export const checksumOf = (sql: string) => createHash('sha256').update(sql, 'utf8').digest('hex');

/** Builds the file record for one migration, refusing names outside the convention. */
export function migrationFile(fileName: string, sql: string): MigrationFile {
  const match = MIGRATION_FILE.exec(fileName);
  if (!match?.[1] || !match[2]) {
    throw new MigrationError(`${fileName}: expected NNNN_snake_case_name.sql`);
  }
  // Transaction control belongs to the runner, which wraps each file in one transaction. Only a
  // whole statement counts: a PL/pgSQL block's BEGIN has no semicolon.
  if (/^\s*(BEGIN|COMMIT|ROLLBACK|START\s+TRANSACTION)\s*;/im.test(sql)) {
    throw new MigrationError(`${fileName}: must not control transactions itself`);
  }
  return { version: Number(match[1]), name: fileName, checksum: checksumOf(sql), sql };
}

/** Sorts files and refuses duplicate sequence numbers. */
export function orderFiles(files: readonly MigrationFile[]): MigrationFile[] {
  const sorted = [...files].sort((a, b) => a.version - b.version);
  for (let i = 1; i < sorted.length; i++) {
    const [previous, current] = [sorted[i - 1], sorted[i]];
    if (previous && current && previous.version === current.version) {
      throw new MigrationError(`${previous.name} and ${current.name} share a sequence number`);
    }
  }
  return sorted;
}

/**
 * Decides what to apply. Forward-only: every applied migration must still exist unchanged, and a
 * new file may only come after the last applied one. Anything else is refused before any SQL runs.
 */
export function planMigrations(
  files: readonly MigrationFile[],
  applied: readonly AppliedMigration[],
): MigrationFile[] {
  const ordered = orderFiles(files);
  const byVersion = new Map(ordered.map((file) => [file.version, file]));
  let lastApplied = 0;
  for (const record of applied) {
    const file = byVersion.get(record.version);
    if (!file || file.name !== record.name) {
      throw new MigrationError(`${record.name} was applied but is missing or renamed`);
    }
    if (file.checksum !== record.checksum) {
      throw new MigrationError(`${record.name} changed after it was applied; add a new migration`);
    }
    lastApplied = Math.max(lastApplied, record.version);
  }
  const appliedVersions = new Set(applied.map((record) => record.version));
  const pending = ordered.filter((file) => !appliedVersions.has(file.version));
  const late = pending.find((file) => file.version < lastApplied);
  if (late) {
    throw new MigrationError(`${late.name} is older than the last applied migration`);
  }
  return pending;
}
