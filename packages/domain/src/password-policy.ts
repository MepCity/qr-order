/**
 * Staff password rules. Length is counted in code points after NFC, the form that is hashed, so
 * two spellings of one password are one password. The upper bound caps the work an attacker can
 * make the key derivation do per request; it is far above what a password manager generates.
 */
export const PASSWORD_LIMITS = Object.freeze({
  minCodePoints: 12,
  maxCodePoints: 128,
} as const);

/**
 * The most common passwords that pass the length rule, lower case, from public breach corpora.
 * Shorter common passwords already fail on length. A small embedded list, by design: the point is
 * to refuse the passwords every credential-stuffing list starts with, not to ship a dictionary.
 */
const COMMON = new Set([
  '123456789012',
  '1234567890123',
  '12345678901234',
  '123456789012345',
  '1234567890qwerty',
  '1q2w3e4r5t6y',
  '1q2w3e4r5t6y7u',
  '1qaz2wsx3edc',
  '1qaz2wsx3edc4rfv',
  'qwertyuiop123',
  'qwertyuiopasdf',
  'qwertyuiopasdfgh',
  'qwerty123456',
  'qwerty1234567',
  'qwertyqwerty',
  'asdfghjkl123',
  'asdfghjklzxc',
  'zxcvbnm12345',
  'password1234',
  'password12345',
  'password123456',
  'passwordpassword',
  'password1password1',
  'p@ssw0rd1234',
  'p@ssword1234',
  'iloveyou1234',
  'iloveyouiloveyou',
  'abc123456789',
  'abcdefghijkl',
  'abcd12345678',
  'administrator',
  'administrator1',
  'admin1234567',
  'adminadmin123',
  'welcome12345',
  'welcome123456',
  'letmein12345',
  'changeme1234',
  'sifre1234567',
  'sifresifre12',
  'parola123456',
  'parolaparola',
  'galatasaray1905',
  'fenerbahce1907',
  'besiktas1903',
  'trabzonspor1967',
  'galatasaray123',
  'fenerbahce123',
  'mustafakemal',
  'mustafakemal1881',
  'ataturk1881',
  'istanbul1453',
  'istanbul34',
  'turkiye1923',
  'cumhuriyet1923',
  '123123123123',
  '121212121212',
  '123321123321',
  '147258369147',
  '159753159753',
  '987654321098',
  '098765432112',
]);

export type PasswordProblem = 'TOO_SHORT' | 'TOO_LONG' | 'TOO_COMMON' | 'CONTAINS_EMAIL';

/** The form that is hashed: NFC, nothing trimmed (leading and trailing spaces are characters). */
export const normalizePassword = (raw: string): string => raw.normalize('NFC');

export function passwordProblem(raw: string, email?: string): PasswordProblem | null {
  if (typeof raw !== 'string') throw new TypeError('password must be a string');
  const password = normalizePassword(raw);
  const length = [...password].length;
  if (length < PASSWORD_LIMITS.minCodePoints) return 'TOO_SHORT';
  if (length > PASSWORD_LIMITS.maxCodePoints) return 'TOO_LONG';
  const lower = password.toLowerCase();
  // One character repeated ("aaaaaaaaaaaa") is as weak as any entry of the list.
  if (COMMON.has(lower) || new Set(lower).size === 1) return 'TOO_COMMON';
  const local = email?.trim().toLowerCase().split('@')[0] ?? '';
  if (local.length >= 4 && lower.includes(local)) return 'CONTAINS_EMAIL';
  return null;
}
