import 'reflect-metadata';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { ExpressAdapter, type NestExpressApplication } from '@nestjs/platform-express';
import { adminBoundary } from './admin/admin-http.js';
import { AdminAuth } from './admin/admin-auth.js';
import { AdminAuthController, STAFF_COOKIE } from './admin/admin-auth.controller.js';
import { AdminLimits, memoryAdminLimiters, type AdminLimiters } from './admin/admin-limits.js';
import { AreasController } from './admin/areas.controller.js';
import { AreasService } from './admin/areas.service.js';
import { AuditController } from './admin/audit.controller.js';
import { AuditService } from './admin/audit.service.js';
import { BoardsController } from './admin/boards.controller.js';
import { BoardsService } from './admin/boards.service.js';
import { BranchesController } from './admin/branches.controller.js';
import { BranchesService } from './admin/branches.service.js';
import { BrandsController } from './admin/brands.controller.js';
import { BrandsService } from './admin/brands.service.js';
import { CallsController } from './admin/calls.controller.js';
import { CallsService } from './admin/calls.service.js';
import { Derivations, type DeriveKey } from './admin/derivations.js';
import { FeedHub, type FeedHubOptions } from './admin/feed-hub.js';
import { FeedListener, type FeedListenerOptions } from './admin/feed-listener.js';
import { FeedStreamService, type FeedStreamOptions } from './admin/feed-stream.service.js';
import { MenuBindingsController } from './admin/menu-bindings.controller.js';
import { MenuBindingsService } from './admin/menu-bindings.service.js';
import { MenuItemsController } from './admin/menu-items.controller.js';
import { MenuItemsService } from './admin/menu-items.service.js';
import { MenuOverridesController } from './admin/menu-overrides.controller.js';
import { MenuOverridesService } from './admin/menu-overrides.service.js';
import { MenuSectionsController } from './admin/menu-sections.controller.js';
import { MenuSectionsService } from './admin/menu-sections.service.js';
import { MenusController } from './admin/menus.controller.js';
import { MenusService } from './admin/menus.service.js';
import { OptionChoicesService } from './admin/option-choices.service.js';
import { OptionGroupsController } from './admin/option-groups.controller.js';
import { OptionGroupsService } from './admin/option-groups.service.js';
import { PaymentAccountController } from './admin/payment-account.controller.js';
import { PaymentAccountService } from './admin/payment-account.service.js';
import { AdminPaymentsController } from './admin/payments.controller.js';
import { AdminPaymentsService } from './admin/payments.service.js';
import { PointsController } from './admin/points.controller.js';
import { PointsService } from './admin/points.service.js';
import { ProductsController } from './admin/products.controller.js';
import { ProductsService } from './admin/products.service.js';
import { QrLinksController } from './admin/qr-links.controller.js';
import { QrLinksService } from './admin/qr-links.service.js';
import { AdminRefundsController } from './admin/refunds.controller.js';
import { AdminRefundsService } from './admin/refunds.service.js';
import { RoundsController } from './admin/rounds.controller.js';
import { RoundsService } from './admin/rounds.service.js';
import { SettingsController } from './admin/settings.controller.js';
import { SettingsService } from './admin/settings.service.js';
import { StaffDatabase } from './admin/staff-database.js';
import { StaffRecovery } from './admin/staff-recovery.js';
import {
  ADMIN_LIMITS,
  StaffController,
  StaffRecoveryController,
} from './admin/staff.controller.js';
import { StaffService } from './admin/staff.service.js';
import { StationsController } from './admin/stations.controller.js';
import { StationsService } from './admin/stations.service.js';
import { TicketsController } from './admin/tickets.controller.js';
import { TicketsService } from './admin/tickets.service.js';
import { VisitsController } from './admin/visits.controller.js';
import { VisitsService } from './admin/visits.service.js';
import type { AppConfig } from './config.js';
import { Database } from './database.js';
import { GuestController } from './guest.controller.js';
import { PAYMENTS_PUBLIC_KEY } from './guest-payments.js';
import { HealthController } from './health.controller.js';
import { HooksDatabase } from './hooks/hooks-database.js';
import { memoryHookLimiters, paymentHooks, type HookLimiters } from './hooks/hooks-http.js';
import {
  UniformErrorFilter,
  bodyParserErrors,
  exactRoutes,
  guestRateLimit,
  requestLogger,
} from './http.js';
import { stdoutLog, type LogSink } from './logging.js';
import { PayReturnController, payReturnPost } from './pay-return.js';
import { resolveClient } from './rate-limit/client-address.js';
import { RateLimits, memoryLimiters, type RateLimiters } from './rate-limit/rate-limits.js';

export interface AppOptions {
  /** Destination for structured log lines. Defaults to JSON on stdout. */
  readonly log?: LogSink;
  /** Rate limiter stores. Defaults to in-memory buckets sized by `config.rateLimits`. */
  readonly limiters?: RateLimiters;
  /** Notification endpoint limiter stores. Defaults to in-memory buckets sized by `config.hooks`. */
  readonly hookLimiters?: HookLimiters;
  /** Admin rate limiter stores. Defaults to in-memory buckets sized by `config.staff.limits`. */
  readonly adminLimiters?: AdminLimiters;
  /** Password key derivation. Defaults to scrypt; tests count calls through it. */
  readonly deriveKey?: DeriveKey;
  /** How a slowed login waits. Defaults to a timer; tests record the wait instead. */
  readonly adminSleep?: (ms: number) => Promise<unknown>;
  /** Live feed stream overrides (concurrency limits, timers, LISTEN client) for tests. */
  readonly feed?: {
    readonly hub?: FeedHubOptions;
    readonly listener?: FeedListenerOptions;
    readonly stream?: FeedStreamOptions;
  };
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
  const hooks = config.hooks
    ? {
        config: config.hooks,
        database: new HooksDatabase(config.hooks.database, log),
        limiters: options.hookLimiters ?? memoryHookLimiters(config.hooks),
      }
    : null;
  const derivations = new Derivations(config.staff.derivations, options.deriveKey);
  const auth = new AdminAuth(staff, adminLimits, derivations, log);
  const staffService = new StaffService(staff, config.staff.mail);
  const recovery = new StaffRecovery(staff, adminLimits, derivations, config.staff.mail, log);
  const brands = new BrandsService(staff);
  const branches = new BranchesService(staff);
  const areas = new AreasService(staff);
  const points = new PointsService(staff);
  const qrLinks = new QrLinksService(staff);
  const settings = new SettingsService(staff);
  const products = new ProductsService(staff);
  const optionGroups = new OptionGroupsService(staff);
  const optionChoices = new OptionChoicesService(staff);
  const menus = new MenusService(staff);
  const menuSections = new MenuSectionsService(staff);
  const menuItems = new MenuItemsService(staff);
  const menuOverrides = new MenuOverridesService(staff);
  const menuBindings = new MenuBindingsService(staff);
  const audit = new AuditService(staff);
  const stations = new StationsService(staff);
  const rounds = new RoundsService(staff);
  const tickets = new TicketsService(staff);
  const visits = new VisitsService(staff);
  const calls = new CallsService(staff);
  const boards = new BoardsService(staff);
  const publicKey = hooks?.config.publicKey ?? null;
  const paymentAccounts = new PaymentAccountService(staff, publicKey, config.paymentsHookBase);
  const adminPayments = new AdminPaymentsService(staff);
  const adminRefunds = new AdminRefundsService(staff);
  const feedHub = new FeedHub(options.feed?.hub);
  const feedListener = new FeedListener(
    config.staff.database,
    feedHub,
    log,
    options.feed?.listener,
  );
  const feedStream = new FeedStreamService(staff, feedHub, log, {
    heartbeatMs: config.feed.heartbeatMs,
    ...options.feed?.stream,
  });
  @Module({
    controllers: [
      GuestController,
      PayReturnController,
      HealthController,
      AdminAuthController,
      StaffRecoveryController,
      StaffController,
      BrandsController,
      BranchesController,
      AreasController,
      PointsController,
      QrLinksController,
      SettingsController,
      ProductsController,
      OptionGroupsController,
      MenusController,
      MenuSectionsController,
      MenuItemsController,
      MenuOverridesController,
      MenuBindingsController,
      AuditController,
      StationsController,
      BoardsController,
      RoundsController,
      TicketsController,
      VisitsController,
      CallsController,
      PaymentAccountController,
      AdminPaymentsController,
      AdminRefundsController,
    ],
    providers: [
      { provide: Database, useFactory: () => database },
      { provide: StaffDatabase, useFactory: () => staff },
      { provide: RateLimits, useValue: limits },
      { provide: AdminAuth, useValue: auth },
      { provide: StaffService, useValue: staffService },
      { provide: StaffRecovery, useValue: recovery },
      { provide: ADMIN_LIMITS, useValue: adminLimits },
      { provide: BrandsService, useValue: brands },
      { provide: BranchesService, useValue: branches },
      { provide: AreasService, useValue: areas },
      { provide: PointsService, useValue: points },
      { provide: QrLinksService, useValue: qrLinks },
      { provide: SettingsService, useValue: settings },
      { provide: ProductsService, useValue: products },
      { provide: OptionGroupsService, useValue: optionGroups },
      { provide: OptionChoicesService, useValue: optionChoices },
      { provide: MenusService, useValue: menus },
      { provide: MenuSectionsService, useValue: menuSections },
      { provide: MenuItemsService, useValue: menuItems },
      { provide: MenuOverridesService, useValue: menuOverrides },
      { provide: MenuBindingsService, useValue: menuBindings },
      { provide: AuditService, useValue: audit },
      { provide: StationsService, useValue: stations },
      { provide: RoundsService, useValue: rounds },
      { provide: TicketsService, useValue: tickets },
      { provide: VisitsService, useValue: visits },
      { provide: CallsService, useValue: calls },
      { provide: BoardsService, useValue: boards },
      { provide: PaymentAccountService, useValue: paymentAccounts },
      { provide: AdminPaymentsService, useValue: adminPayments },
      { provide: AdminRefundsService, useValue: adminRefunds },
      { provide: PAYMENTS_PUBLIC_KEY, useValue: publicKey },
      { provide: FeedHub, useValue: feedHub },
      { provide: FeedListener, useFactory: () => feedListener },
      { provide: FeedStreamService, useValue: feedStream },
      { provide: STAFF_COOKIE, useValue: config.staff.cookie },
      // Closes the notification endpoint's pool with the application.
      { provide: HooksDatabase, useFactory: () => hooks?.database ?? null },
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
  // Payment notifications and browser POST returns: handled before the JSON body parser.
  app.use(paymentHooks(hooks, config.proxy, log));
  app.use(payReturnPost(config.paymentsReturnBase));
  app.useBodyParser('json', { limit: config.bodyLimit });
  app.use(bodyParserErrors);
  app.useGlobalFilters(new UniformErrorFilter(log));
  return app;
}
