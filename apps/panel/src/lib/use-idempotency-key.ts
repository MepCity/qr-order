'use client';

import { useState } from 'react';
import { IdempotencyKeyTracker } from './idempotency';

/** One `IdempotencyKeyTracker` per form instance; see the class for the key lifecycle. */
export function useIdempotencyKey(): IdempotencyKeyTracker {
  const [tracker] = useState(() => new IdempotencyKeyTracker());
  return tracker;
}
