import { Controller, Get, Header, Inject } from '@nestjs/common';
import { Database } from './database.js';
import { ApiError } from './errors.js';

/** Probes for process supervisors. Outside /v1: not part of the guest contract. */
@Controller()
export class HealthController {
  constructor(@Inject(Database) private readonly store: Database) {}

  /** Liveness: the process answers. Never touches dependencies. */
  @Get('healthz')
  @Header('Cache-Control', 'no-store')
  health() {
    return { status: 'ok' };
  }

  /** Readiness: the database accepts queries. */
  @Get('readyz')
  @Header('Cache-Control', 'no-store')
  async ready() {
    try {
      await this.store.ping();
    } catch {
      throw new ApiError(503, 'NOT_READY', undefined, 5);
    }
    return { status: 'ok' };
  }
}
