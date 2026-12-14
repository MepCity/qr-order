import { describe, expect, it } from 'vitest';
import { AdminApiError } from './errors';
import { IdempotencyKeyTracker, stableStringify } from './idempotency';

function sequentialKeys(): () => string {
  let n = 0;
  return () => `key-${++n}`;
}

describe('stableStringify', () => {
  it('is independent of object key order at every depth', () => {
    const a = { name: 'Latte', price: { minor: 100, currency: 'TRY' }, tags: [{ b: 1, a: 2 }] };
    const b = { tags: [{ a: 2, b: 1 }], price: { currency: 'TRY', minor: 100 }, name: 'Latte' };
    expect(stableStringify(a)).toBe(stableStringify(b));
  });

  it('keeps array order, distinguishes values and drops undefined members like JSON does', () => {
    expect(stableStringify([1, 2])).not.toBe(stableStringify([2, 1]));
    expect(stableStringify({ a: '1' })).not.toBe(stableStringify({ a: 1 }));
    expect(stableStringify({ a: 1, b: undefined })).toBe(stableStringify({ a: 1 }));
    expect(stableStringify(null)).toBe('null');
    expect(stableStringify(undefined)).toBe('null');
  });
});

describe('IdempotencyKeyTracker', () => {
  it('reuses the key when the same inputs are retried after a failure', () => {
    const tracker = new IdempotencyKeyTracker(sequentialKeys());
    const first = tracker.keyFor('/brands', { name: 'A', theme: 'default' });
    tracker.failed(new AdminApiError(0, 'NETWORK'));
    tracker.failed(new AdminApiError(500, 'INTERNAL'));
    expect(tracker.keyFor('/brands', { theme: 'default', name: 'A' })).toBe(first);
  });

  it('issues a new key when the body or the target changes', () => {
    const tracker = new IdempotencyKeyTracker(sequentialKeys());
    const first = tracker.keyFor('/brands', { name: 'A' });
    tracker.failed(new AdminApiError(400, 'INVALID_REQUEST'));
    const second = tracker.keyFor('/brands', { name: 'B' });
    expect(second).not.toBe(first);
    const third = tracker.keyFor('/menus/m1/sections', { name: 'B' });
    expect(third).not.toBe(second);
    expect(tracker.keyFor('/menus/m1/sections', { name: 'B' })).toBe(third);
  });

  it('rotates after REQUEST_KEY_REUSED so resubmitting the same inputs gets a fresh key', () => {
    const tracker = new IdempotencyKeyTracker(sequentialKeys());
    const first = tracker.keyFor('/points', { kind: 'TABLE' });
    tracker.failed(new AdminApiError(409, 'REQUEST_KEY_REUSED'));
    const second = tracker.keyFor('/points', { kind: 'TABLE' });
    expect(second).not.toBe(first);
    expect(tracker.keyFor('/points', { kind: 'TABLE' })).toBe(second);
  });

  it('rotates after success so an identical second creation is a new request', () => {
    const tracker = new IdempotencyKeyTracker(sequentialKeys());
    const first = tracker.keyFor('/invitations', { email: 'a@example.test', role: 'STAFF' });
    tracker.succeeded();
    expect(tracker.keyFor('/invitations', { email: 'a@example.test', role: 'STAFF' })).not.toBe(
      first,
    );
  });

  it('uses UUID v4 keys by default', () => {
    const key = new IdempotencyKeyTracker().keyFor('/menus', { name: 'x' });
    expect(key).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });
});
