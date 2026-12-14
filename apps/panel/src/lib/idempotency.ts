import { AdminApiError } from './errors';

/**
 * Generates a lowercase UUID v4 for Idempotency-Key headers on admin create endpoints.
 * Prefer `IdempotencyKeyTracker` (or `useIdempotencyKey`) over calling this directly in forms.
 */
export function createIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID().toLowerCase();
  }
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * Serialises a JSON-like value with object keys sorted so that two structurally equal request
 * bodies produce the same string regardless of key insertion order. Undefined object members are
 * dropped (as JSON.stringify does when the body is sent).
 */
export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value) ?? 'null';
  }
  if (Array.isArray(value)) {
    return '[' + value.map((entry: unknown) => stableStringify(entry ?? null)).join(',') + ']';
  }
  const record = value as Readonly<Record<string, unknown>>;
  const members = Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .sort()
    .map((key) => JSON.stringify(key) + ':' + stableStringify(record[key]));
  return '{' + members.join(',') + '}';
}

/**
 * Binds an Idempotency-Key to the exact request it protects. Retrying the same target and body
 * reuses the key (so a lost response cannot create a duplicate); any change to the inputs, a
 * success, or a 409 REQUEST_KEY_REUSED from the API yields a fresh key.
 */
export class IdempotencyKeyTracker {
  private key: string;
  private digest: string | null = null;

  constructor(private readonly generate: () => string = createIdempotencyKey) {
    this.key = generate();
  }

  /** Returns the key to send for `target` + `body`, rotating it when the inputs changed. */
  keyFor(target: string, body: unknown): string {
    const digest = stableStringify({ target, body });
    if (this.digest !== null && this.digest !== digest) this.rotate();
    this.digest = digest;
    return this.key;
  }

  /** Call after the create request succeeded: the next submission is a new request. */
  succeeded(): void {
    this.rotate();
  }

  /** Call with the request error: a reused-key conflict releases the key for the next attempt. */
  failed(error: unknown): void {
    if (isKeyReused(error)) this.rotate();
  }

  private rotate(): void {
    this.key = this.generate();
    this.digest = null;
  }
}

export function isKeyReused(error: unknown): boolean {
  return error instanceof AdminApiError && error.code === 'REQUEST_KEY_REUSED';
}
