import { deriveStaffKey, type StaffKdf } from '@qr/database';
import { ApiError } from '../errors.js';

/** Derives a password key: scrypt in production, a counting wrapper in tests. */
export type DeriveKey = (password: string, salt: Buffer, kdf: StaffKdf) => Promise<Buffer>;

/**
 * Bounds the memory and CPU that password derivation can take: `concurrency` derivations at once
 * (each scrypt at the production cost holds 128 MiB), at most `queue` waiting. A full queue answers
 * 429 at once rather than letting requests pile up.
 */
export class Derivations {
  private running = 0;
  private readonly waiting: (() => void)[] = [];

  constructor(
    private readonly limits: { readonly concurrency: number; readonly queue: number },
    private readonly derive: DeriveKey = deriveStaffKey,
  ) {}

  async run(password: string, salt: Buffer, kdf: StaffKdf): Promise<Buffer> {
    if (this.running >= this.limits.concurrency) {
      if (this.waiting.length >= this.limits.queue)
        throw new ApiError(429, 'RATE_LIMITED', undefined, 1);
      await new Promise<void>((resolve) => this.waiting.push(resolve));
    } else {
      this.running++;
    }
    try {
      return await this.derive(password, salt, kdf);
    } finally {
      // Hand the slot straight to the next waiter, so `running` never drops below the queue.
      const next = this.waiting.shift();
      if (next) next();
      else this.running--;
    }
  }
}
