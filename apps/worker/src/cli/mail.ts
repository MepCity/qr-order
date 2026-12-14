import { mailCommand } from '../mail-main.js';

// Usage: QR_MAILER_DATABASE=postgresql://qr_mailer:…@host/db QR_PANEL_ORIGIN=https://panel…
//   QR_MAIL_MODE=log|disabled node apps/worker/dist/cli/mail.js
// Delivers the staff mail the database queued (invitations, password resets) once and exits;
// scheduling is the caller's concern. `log` prints the links and runs only with QR_MODE=local and
// a loopback panel origin; `disabled` (the default) refuses to run. A real transport plugs into
// the Mailer port (src/mail.ts) when one is chosen.
// Optional: QR_MAIL_BATCH_SIZE (at most 100), QR_MAIL_CONNECT_TIMEOUT_MS.
// Exit codes: 0 done, 1 run failed or a mail failed, 2 invalid environment, 3 database unreachable.
process.exitCode = await mailCommand({ env: process.env });
