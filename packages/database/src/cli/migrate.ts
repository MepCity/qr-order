import { migrate } from '../migrations/runner.js';

// Usage: QR_MIGRATE_DATABASE=postgresql://qr_owner:…@host/db pnpm --filter @qr/database migrate
const connectionString = process.env.QR_MIGRATE_DATABASE;
if (!connectionString || !URL.canParse(connectionString)) {
  console.error('QR_MIGRATE_DATABASE must be the qr_owner connection string.');
  process.exit(2);
}
try {
  const result = await migrate({ connectionString, log: (line) => console.log(line) });
  console.log(
    `migrations: ${result.applied.length} applied, ${result.alreadyApplied} already applied`,
  );
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}
