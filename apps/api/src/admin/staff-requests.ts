import { PASSWORD_LIMITS, STAFF_ROLES } from '@qr/domain';
import { z } from 'zod';

/** As identity.staff_users stores it: trimmed, lower case, 3–254 characters, one `@`. */
export const staffEmail = z
  .string()
  .max(320)
  .transform((raw) => raw.trim().toLowerCase())
  .pipe(
    z
      .string()
      .min(3)
      .max(254)
      .regex(/^[^@\s]+@[^@\s]+$/),
  );

const role = z.enum(STAFF_ROLES);

/** Single-use invitation and reset tokens: 256 bits, base64url (identity.new_token). */
const token = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

/** See admin-requests.ts: two UTF-16 units per code point bound a password the policy accepts. */
const password = z
  .string()
  .min(1)
  .max(PASSWORD_LIMITS.maxCodePoints * 2);

const displayName = z
  .string()
  .max(200)
  .transform((raw) => raw.trim())
  .pipe(z.string().min(1).max(100));

export const roleBody = z.strictObject({ role });

export const invitationBody = z.strictObject({ email: staffEmail, role });

export const tokenBody = z.strictObject({ token });

/** A new account only; an existing one joins while signed in (tokenBody). */
export const acceptBody = z.strictObject({ token, password, displayName });

export const resetRequestBody = z.strictObject({ email: staffEmail });

export const resetConfirmBody = z.strictObject({ token, newPassword: password });
