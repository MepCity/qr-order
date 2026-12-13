import pg from 'pg';
import { CLEANUP_DEFAULTS, runCleanup } from '../cleanup.js';

// Usage: QR_WORKER_DATABASE=postgresql://qr_worker:…@host/db node apps/worker/dist/cli/cleanup.js
// Runs once and exits; scheduling (cron, a systemd timer, a platform job) is the caller's concern.
// Optional: QR_CLEANUP_BATCH_SIZE, QR_CLEANUP_SESSION_GRACE_MINUTES.
const url = process.env.QR_WORKER_DATABASE;
if (!url || !URL.canParse(url) || decodeURIComponent(new URL(url).username) !== 'qr_worker') {
  console.error('QR_WORKER_DATABASE must be the qr_worker connection string.');
  process.exit(2);
}

function optionalInteger(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 1) {
    console.error(name + ' must be a positive integer.');
    process.exit(2);
  }
  return value;
}

const client = new pg.Client({
  connectionString: url,
  application_name: 'qr-cleanup',
  statement_timeout: 30_000,
  lock_timeout: 5_000,
});
await client.connect();
try {
  const result = await runCleanup(client, {
    batchSize: optionalInteger('QR_CLEANUP_BATCH_SIZE', CLEANUP_DEFAULTS.batchSize),
    sessionGraceMinutes: optionalInteger(
      'QR_CLEANUP_SESSION_GRACE_MINUTES',
      CLEANUP_DEFAULTS.sessionGraceMinutes,
    ),
  });
  console.log(JSON.stringify({ time: new Date().toISOString(), event: 'cleanup', ...result }));
} catch (error) {
  console.error(
    JSON.stringify({
      time: new Date().toISOString(),
      event: 'cleanup_failed',
      error: error instanceof Error ? error.message : String(error),
    }),
  );
  process.exitCode = 1;
} finally {
  await client.end();
}
