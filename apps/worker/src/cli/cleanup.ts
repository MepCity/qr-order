import { cleanupCommand } from '../cli-main.js';

// Usage: QR_WORKER_DATABASE=postgresql://qr_worker:…@host/db node apps/worker/dist/cli/cleanup.js
// Runs once and exits; scheduling (cron, a systemd timer, a platform job) is the caller's concern.
// Optional: QR_CLEANUP_BATCH_SIZE, QR_CLEANUP_SESSION_GRACE_MINUTES, QR_CLEANUP_CONNECT_TIMEOUT_MS.
// Exit codes: 0 done, 1 run failed, 2 invalid environment, 3 database unreachable or login refused.
process.exitCode = await cleanupCommand({ env: process.env });
