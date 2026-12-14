import type { ProviderAdapter } from './provider.js';

/**
 * The adapters a payments service runs with, by provider and mode. A provider and mode without
 * an adapter is not served: its work stays where it is and the service says so in its log. The
 * platform switches (decision 58) are the database's: a switched-off provider's work is never
 * handed out (claims answer BLOCKED), whatever is registered here.
 */
export class ProviderRegistry {
  private readonly adapters = new Map<string, ProviderAdapter>();

  constructor(adapters: readonly ProviderAdapter[] = []) {
    for (const adapter of adapters) this.register(adapter);
  }

  register(adapter: ProviderAdapter): void {
    const key = adapter.provider + '/' + adapter.mode;
    if (this.adapters.has(key)) throw new Error('an adapter is registered twice: ' + key);
    this.adapters.set(key, adapter);
  }

  /** By the database's provider and mode names (PaymentProvider, PaymentAccountMode). */
  get(provider: string, mode: string): ProviderAdapter | undefined {
    return this.adapters.get(provider + '/' + mode);
  }

  get size(): number {
    return this.adapters.size;
  }
}
