import { paymentsCommand } from '../payments/main.js';

// Usage: QR_PAYMENTS_DATABASE=postgresql://qr_payments:…@host/db QR_PAYMENTS_PRIVATE_KEYS=v1:…
//   QR_PAYMENTS_RETURN_BASE=https://storefront… QR_PAYMENTS_HOOK_BASE=https://api…
//   node apps/worker/dist/cli/payments.js [--once]
// The payments service (docs/tahsilat.md "G2a"): runs until SIGINT/SIGTERM, finishing the work
// in hand; `--once` runs one cycle and exits. QR_SIMULATOR_ORIGIN (local mode only) registers
// the simulator's adapter. The private keys are secrets: never logged.
// Exit codes: 0 done, 1 a step failed (--once), 2 invalid environment, 3 database unreachable.
const stop = new Promise<void>((resolve) => {
  process.once('SIGINT', () => resolve());
  process.once('SIGTERM', () => resolve());
});
process.exitCode = await paymentsCommand({ env: process.env, args: process.argv.slice(2), stop });
process.exit();
