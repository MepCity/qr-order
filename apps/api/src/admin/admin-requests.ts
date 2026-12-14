import { PASSWORD_LIMITS } from '@qr/domain';
import { z } from 'zod';

/** RFC 5321 bounds an address at 254 characters; the database compares it lower-cased. */
const email = z.string().trim().min(3).max(254);

/**
 * A password as sent. Two UTF-16 units per code point at most, so any password the policy
 * accepts fits; the policy itself (code points after NFC) applies when one is set.
 */
const password = z
  .string()
  .min(1)
  .max(PASSWORD_LIMITS.maxCodePoints * 2);

export const loginBody = z.strictObject({ email, password });

export const tenantBody = z.strictObject({ tenantId: z.uuid() });

export const passwordBody = z.strictObject({
  currentPassword: password,
  newPassword: password,
});

export const sessionId = z.uuid();
