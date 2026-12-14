import 'reflect-metadata';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { ExpressAdapter, type NestExpressApplication } from '@nestjs/platform-express';
import { adminBoundary } from './admin/admin-http.js';
import { AdminAuth } from './admin/admin-auth.js';
import { AdminAuthController, STAFF_COOKIE } from './admin/admin-auth.controller.js';
import { AdminLimits, memoryAdminLimiters, type AdminLimiters } from './admin/admin-limits.js';
import { Derivations, type DeriveKey } from './admin/derivations.js';
import { StaffDatabase } from './admin/staff-database.js';
import type { AppConfig } from './config.js';
import { Database } from './database.js';
import { GuestController } from './guest.controller.js';
import { HealthController } from './health.controller.js';
import {
  UniformErrorFilter,
  bodyParserErrors,
  exactRoutes,
  guestRateLimit,
  requestLogger,
} from './http.js';
import { stdoutLog, type LogSink } from './logging.js';
import { resolveClient } from './rate-limit/client-address.js';
import { RateLimits, memoryLimiters, type RateLimiters } from './rate-limit/rate-limits.js';

export interface AppOptions {
  /** Destination for structured log lines. Defaults to JSON on stdout. */
  readonly log?: LogSink;
  /** Rate limiter stores. Defaults to in-memory buckets sized by `config.rateLimits`. */
  readonly limiters?: RateLimiters;
  /** Admin rate limiter stores. Defaults to in-memory buckets sized by `config.staff.limits`. */
  readonly adminLimiters?: AdminLimiters;
  /** Password key derivation. Defaults to scrypt; tests count calls through it. */
  readonly deriveKey?: DeriveKey;
  /** How a slowed login waits. Defaults to a timer; tests record the wait instead. */
  readonly adminSleep?: (ms: number) => Promise<unknown>;
}

export async function createApp(config: AppConfig, options: AppOptions = {}) {
  const log = options.log ?? stdoutLog;
  // Created here rather than by the container: the rate limiter, which runs before the router,
  // looks tokens up through the same pool. The factory provider still gets its shutdown hook.
  const database = new Database(config.database, log);
  const limits = new RateLimits(
    options.limiters ?? memoryLimiters(config.rateLimits),
    config.proxy,
    (token) => database.pointOf(token),
  );
  const staff = new StaffDatabase(config.staff.database, log);
  const adminLimits = new AdminLimits(
    options.adminLimiters ?? memoryAdminLimiters(config.staff.limits),
    config.proxy,
    options.adminSleep,
  );
  const auth = new AdminAuth(
    staff,
    adminLimits,
    new Derivations(config.staff.derivations, options.deriveKey),
    log,
  );
  @Module({
    controllers: [GuestController, HealthController, AdminAuthController],
    providers: [
      { provide: Database, useFactory: () => database },
      { provide: StaffDatabase, useFactory: () => staff },
      { provide: RateLimits, useValue: limits },
      { provide: AdminAuth, useValue: auth },
      { provide: STAFF_COOKIE, useValue: config.staff.cookie },
    ],
  })
  class ApiModule {}
  // Forwarding headers are never trusted by Express itself; see rate-limit/client-address.ts.
  const adapter = new ExpressAdapter();
  adapter.set('trust proxy', false);
  const app = await NestFactory.create<NestExpressApplication>(ApiModule, adapter, {
    logger: ['error', 'warn'],
    bodyParser: false,
  });
  app.disable('x-powered-by');
  // Order matters: the request id exists before parsing, so parser failures are logged with it.
  app.use(requestLogger(log, (req) => resolveClient(req, config.proxy).source));
  // Routing is exact: `/V1/Q/…`, `/v1/q/…/menu/` and the like are 404, not aliases.
  app.use(exactRoutes);
  // Everything under /v1/admin/: no-store, forged writes refused, per-client limits; before the
  // body is read and parsed. Guest limits likewise.
  app.use(adminBoundary(config.staff.panelOrigin, adminLimits));
  app.use(guestRateLimit(limits));
  app.useBodyParser('json', { limit: config.bodyLimit });
  app.use(bodyParserErrors);
  app.useGlobalFilters(new UniformErrorFilter(log));
  return app;
}
