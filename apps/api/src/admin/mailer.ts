import { ApiError } from '../errors.js';

/**
 * Staff mail is queued by the database itself: create_invitation and request_password_reset
 * generate the token, keep its hash and put the raw token into identity.mail_outbox, which this
 * process (qr_staff) can neither read nor write. The worker's mail command delivers it as
 * qr_mailer (apps/worker/src/mail.ts holds the Mailer port and the local logging adapter). The API
 * only refuses to queue mail when delivery is switched off, so nothing waits for a mail that will
 * never come.
 */
export function requireMail(mode: 'log' | 'disabled'): void {
  if (mode === 'disabled') throw new ApiError(503, 'MAIL_DISABLED');
}
