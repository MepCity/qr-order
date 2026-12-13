import 'reflect-metadata';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { ExpressAdapter, type NestExpressApplication } from '@nestjs/platform-express';
import type { AppConfig } from './config.js';
import { Database } from './database.js';
import { GuestController } from './guest.controller.js';
import { HealthController } from './health.controller.js';
import { UniformErrorFilter, bodyParserErrors, exactRoutes, requestLogger } from './http.js';
import { stdoutLog, type LogSink } from './logging.js';
import { RateLimits, memoryLimiters, type RateLimiters } from './rate-limit/rate-limits.js';

export interface AppOptions {
  /** Destination for structured log lines. Defaults to JSON on stdout. */
  readonly log?: LogSink;
  /** Rate limiter stores. Defaults to in-memory buckets sized by `config.rateLimits`. */
  readonly limiters?: RateLimiters;
}

export async function createApp(config: AppConfig, options: AppOptions = {}) {
  const log = options.log ?? stdoutLog;
  const limits = new RateLimits(
    options.limiters ?? memoryLimiters(config.rateLimits),
    config.proxy,
  );
  @Module({
    controllers: [GuestController, HealthController],
    providers: [
      { provide: Database, useFactory: () => new Database(config.database, log) },
      { provide: RateLimits, useValue: limits },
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
  app.use(requestLogger(log));
  // Routing is exact: `/V1/Q/…`, `/v1/q/…/menu/` and the like are 404, not aliases.
  app.use(exactRoutes);
  app.useBodyParser('json', { limit: config.bodyLimit });
  app.use(bodyParserErrors);
  app.useGlobalFilters(new UniformErrorFilter(log));
  return app;
}
