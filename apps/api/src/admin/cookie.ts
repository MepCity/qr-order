import type { StaffCookieConfig } from '../config.js';

/** As long as the absolute session lifetime; the database ends idle sessions sooner. */
const MAX_AGE_SECONDS = 30 * 24 * 60 * 60;

/**
 * The value of cookie `name` in a Cookie header, or undefined. When the header names it more than
 * once (a sibling path or subdomain planting a second one), none is trusted.
 */
export function readCookie(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;
  const values = header
    .split(';')
    .map((part) => part.trim())
    .filter((part) => part.startsWith(name + '='))
    .map((part) => part.slice(name.length + 1));
  return values.length === 1 ? values[0] : undefined;
}

/** HttpOnly, SameSite=Lax, Path=/, no Domain; Secure unless the local insecure mode is on. */
export function sessionCookie(config: StaffCookieConfig, token: string): string {
  return [
    `${config.name}=${token}`,
    'Path=/',
    `Max-Age=${MAX_AGE_SECONDS}`,
    'HttpOnly',
    'SameSite=Lax',
    ...(config.secure ? ['Secure'] : []),
  ].join('; ');
}

export function clearedCookie(config: StaffCookieConfig): string {
  return [
    `${config.name}=`,
    'Path=/',
    'Max-Age=0',
    'HttpOnly',
    'SameSite=Lax',
    ...(config.secure ? ['Secure'] : []),
  ].join('; ');
}
