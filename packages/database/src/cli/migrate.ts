import { migrate } from '../migrations/runner.js';

// Usage: QR_MIGRATE_DATABASE=postgresql://qr_owner:…@host/db pnpm --filter @qr/database migrate
// Optional, in milliseconds: QR_MIGRATE_LOCK_TIMEOUT_MS, QR_MIGRATE_STATEMENT_TIMEOUT_MS.
// The connection must be direct or session-pooled, never through a transaction pooler.
const connectionString = process.env.QR_MIGRATE_DATABASE;
if (!connectionString || !URL.canParse(connectionString)) {
  console.error('QR_MIGRATE_DATABASE must be the qr_owner connection string.');
  process.exit(2);
}

function optionalMs(name: string): number | undefined {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return undefined;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 1) {
    console.error(name + ' must be a positive number of milliseconds.');
    process.exit(2);
  }
  return value;
}

const lockTimeoutMs = optionalMs('QR_MIGRATE_LOCK_TIMEOUT_MS');
const statementTimeoutMs = optionalMs('QR_MIGRATE_STATEMENT_TIMEOUT_MS');
try {
  const result = await migrate({
    connectionString,
    ...(lockTimeoutMs === undefined ? {} : { lockTimeoutMs }),
    ...(statementTimeoutMs === undefined ? {} : { statementTimeoutMs }),
    log: (line) => console.log(line),
  });
  console.log(
    `migrations: ${result.applied.length} applied, ${result.alreadyApplied} already applied`,
  );
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}
