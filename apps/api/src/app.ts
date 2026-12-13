import 'reflect-metadata';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { AppConfig } from './config.js';
import { Database } from './database.js';
import { GuestController } from './guest.controller.js';
import { HealthController } from './health.controller.js';
import { UniformErrorFilter, bodyParserErrors, requestLogger } from './http.js';
import { stdoutLog, type LogSink } from './logging.js';

export interface AppOptions {
  /** Destination for structured log lines. Defaults to JSON on stdout. */
  readonly log?: LogSink;
}

export async function createApp(config: AppConfig, options: AppOptions = {}) {
  const log = options.log ?? stdoutLog;
  @Module({
    controllers: [GuestController, HealthController],
    providers: [{ provide: Database, useFactory: () => new Database(config.database, log) }],
  })
  class ApiModule {}
  const app = await NestFactory.create<NestExpressApplication>(ApiModule, {
    logger: ['error', 'warn'],
    bodyParser: false,
  });
  app.disable('x-powered-by');
  // Order matters: the request id exists before parsing, so parser failures are logged with it.
  app.use(requestLogger(log));
  app.useBodyParser('json', { limit: config.bodyLimit });
  app.use(bodyParserErrors);
  app.useGlobalFilters(new UniformErrorFilter(log));
  return app;
}
