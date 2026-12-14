import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { PATH_METADATA } from '@nestjs/common/constants.js';
import { PAYMENT_ERRORS, STAFF_ACTIONS, STAFF_ROLES, can, type StaffRole } from '@qr/domain';
import { describe, expect, it } from 'vitest';
import { AdminAuthController } from '../../src/admin/admin-auth.controller.js';
import { SAFE_METHODS, adminBoundary } from '../../src/admin/admin-http.js';
import type { AdminLimits } from '../../src/admin/admin-limits.js';
import { AreasController } from '../../src/admin/areas.controller.js';
import { AuditController } from '../../src/admin/audit.controller.js';
import { BoardsController } from '../../src/admin/boards.controller.js';
import { BranchesController } from '../../src/admin/branches.controller.js';
import { BrandsController } from '../../src/admin/brands.controller.js';
import { CallsController } from '../../src/admin/calls.controller.js';
import { MenuBindingsController } from '../../src/admin/menu-bindings.controller.js';
import { MenuItemsController } from '../../src/admin/menu-items.controller.js';
import { MenuOverridesController } from '../../src/admin/menu-overrides.controller.js';
import { MenuSectionsController } from '../../src/admin/menu-sections.controller.js';
import { MenusController } from '../../src/admin/menus.controller.js';
import { OptionGroupsController } from '../../src/admin/option-groups.controller.js';
import { PaymentAccountController } from '../../src/admin/payment-account.controller.js';
import { AdminPaymentsController } from '../../src/admin/payments.controller.js';
import { PointsController } from '../../src/admin/points.controller.js';
import { ProductsController } from '../../src/admin/products.controller.js';
import { QrLinksController } from '../../src/admin/qr-links.controller.js';
import { AdminRefundsController } from '../../src/admin/refunds.controller.js';
import { RoundsController } from '../../src/admin/rounds.controller.js';
import { SettingsController } from '../../src/admin/settings.controller.js';
import { StaffController, StaffRecoveryController } from '../../src/admin/staff.controller.js';
import { StationsController } from '../../src/admin/stations.controller.js';
import { TicketsController } from '../../src/admin/tickets.controller.js';
import { VisitsController } from '../../src/admin/visits.controller.js';
import { expectOneRow, requirePermission, staffError } from '../../src/admin/staff-errors.js';
import { clearedCookie, readCookie, sessionCookie } from '../../src/admin/cookie.js';
import { Derivations } from '../../src/admin/derivations.js';
import { ApiError } from '../../src/errors.js';
import { ADMIN_PREFIX, SERVED_ROUTES, loggedRoute, matchRoute } from '../../src/http.js';

const secure = { name: '__Host-qr-staff', secure: true };

describe('staff cookie', () => {
  it('is HttpOnly, Secure, SameSite=Lax, Path=/ and has no Domain', () => {
    const cookie = sessionCookie(secure, 'abc');
    expect(cookie.split('; ')).toEqual([
      '__Host-qr-staff=abc',
      'Path=/',
      'Max-Age=2592000',
      'HttpOnly',
      'SameSite=Lax',
      'Secure',
    ]);
    expect(cookie).not.toMatch(/Domain/i);
    expect(clearedCookie(secure)).toContain('Max-Age=0');
    expect(sessionCookie({ name: 'qr-staff', secure: false }, 'x')).not.toContain('Secure');
  });

  it('is read only when sent exactly once', () => {
    expect(readCookie('a=1; __Host-qr-staff=tok; b=2', '__Host-qr-staff')).toBe('tok');
    expect(readCookie('__Host-qr-staff=one; __Host-qr-staff=two', '__Host-qr-staff')).toBe(
      undefined,
    );
    expect(readCookie('x__Host-qr-staff=tok', '__Host-qr-staff')).toBe(undefined);
    expect(readCookie(undefined, '__Host-qr-staff')).toBe(undefined);
  });
});

describe('admin routes', () => {
  it.each([
    ['POST', '/v1/admin/auth/login', 'login'],
    ['POST', '/v1/admin/auth/password', 'login'],
    ['GET', '/v1/admin/auth/me', 'admin'],
    ['DELETE', '/v1/admin/auth/sessions/0b7c4a43-5f0e-4f6c-9a43-2b4c0a3b1c11', 'admin'],
    // Without a session: the login family, so before any key derivation.
    ['POST', '/v1/admin/auth/invitations/inspect', 'login'],
    ['POST', '/v1/admin/auth/invitations/accept', 'login'],
    ['POST', '/v1/admin/auth/password-reset/request', 'login'],
    ['POST', '/v1/admin/auth/password-reset/confirm', 'login'],
    ['GET', '/v1/admin/staff', 'admin'],
    ['PATCH', '/v1/admin/staff/0b7c4a43-5f0e-4f6c-9a43-2b4c0a3b1c11', 'admin'],
    ['POST', '/v1/admin/invitations', 'admin'],
    // Joining with a signed-in account: a session route like any other.
    ['POST', '/v1/admin/invitations/join', 'admin'],
    ['GET', '/v1/admin/audit', 'admin'],
  ])('%s %s is an admin route limited as %s', (method, path, admin) => {
    expect(matchRoute(method, path)).toMatchObject({ admin });
    expect(matchRoute(method, path)).not.toHaveProperty('token');
  });

  it.each([
    ['GET', '/v1/admin/auth/login'],
    ['POST', '/v1/admin/auth/login/'],
    ['POST', '/V1/admin/auth/login'],
    ['OPTIONS', '/v1/admin/auth/login'],
    ['DELETE', '/v1/admin/auth/sessions/a/b'],
    ['PUT', '/v1/admin/auth/tenant'],
  ])('%s %s is not served', (method, path) => {
    expect(matchRoute(method, path).route).toBe('UNMATCHED');
  });

  it('logs the session route template, never the id', () => {
    expect(loggedRoute('DELETE', '/v1/admin/auth/sessions/abc')).toEqual({
      route: '/v1/admin/auth/sessions/:id',
    });
  });
});

describe('admin boundary', () => {
  const admitted: string[] = [];
  const limits = {
    admit: (_req: IncomingMessage, limit: string) => admitted.push(limit),
  } as unknown as AdminLimits;
  const boundary = adminBoundary('https://panel.example', limits);
  const run = (method: string, url: string, headers: Record<string, string>) => {
    let result: unknown = 'not called';
    const set: Record<string, string> = {};
    boundary(
      { method, url, headers } as unknown as IncomingMessage,
      { setHeader: (k: string, v: string) => (set[k] = v) } as unknown as ServerResponse,
      (error?: unknown) => (result = error),
    );
    return {
      result: result instanceof ApiError ? `${result.status} ${result.code}` : result,
      cache: set['Cache-Control'],
    };
  };
  const panel = { origin: 'https://panel.example', 'x-qr-panel': '1' };

  it('lets a state change through only with the exact origin and the panel header', () => {
    expect(run('POST', '/v1/admin/auth/login', panel).result).toBeUndefined();
    expect(run('DELETE', '/v1/admin/auth/sessions', panel).result).toBeUndefined();
    for (const headers of [
      {},
      { origin: 'https://panel.example' },
      { 'x-qr-panel': '1' },
      { origin: 'https://evil.example', 'x-qr-panel': '1' },
      { origin: 'https://panel.example.evil.example', 'x-qr-panel': '1' },
      { origin: 'http://panel.example', 'x-qr-panel': '1' },
      { origin: 'https://panel.example/', 'x-qr-panel': '1' },
      { origin: 'null', 'x-qr-panel': '1' },
      { origin: 'https://panel.example', 'x-qr-panel': 'true' },
    ])
      expect(run('POST', '/v1/admin/auth/logout', headers).result).toBe('403 ORIGIN_REFUSED');
  });

  it('guards every served route under the prefix, and only those', () => {
    const admin = SERVED_ROUTES.filter((r) => r.route.startsWith(ADMIN_PREFIX));
    // 86 of K1–K3, 12 of K4, 1 of audit, 28 of E2 operations, 12 of G2b payments.
    expect(admin.length).toBe(139);
    for (const { verb, route } of SERVED_ROUTES) {
      const url = route
        .replace(':token', 'a'.repeat(43))
        .replace(':returnCode', 'b'.repeat(43))
        .replace(':accountId', randomUUID())
        .replace(':scope', 'branch')
        .replace(':menuId', randomUUID())
        .replace(':sectionId', 'coffee')
        .replace(':productId', 'latte')
        .replace(':groupId', 'milk')
        .replace(':choiceId', 'oat')
        .replace(':itemNo', '1')
        .replace(':id', randomUUID());
      const inside = route.startsWith(ADMIN_PREFIX);
      // Every admin route has a rate-limit family; no other route has one.
      expect({ route, admin: matchRoute(verb, url).admin !== undefined }).toEqual({
        route,
        admin: inside,
      });
      admitted.length = 0;
      const plain = run(verb, url, {});
      expect({ route, cache: plain.cache, limited: admitted.length }).toEqual({
        route,
        cache: inside ? 'no-store' : undefined,
        limited: inside && SAFE_METHODS.has(verb) ? 1 : 0,
      });
      // A state-changing route under the prefix cannot be reached without the guard.
      if (inside && !SAFE_METHODS.has(verb))
        expect({ route, result: plain.result }).toEqual({ route, result: '403 ORIGIN_REFUSED' });
      else expect({ route, result: plain.result }).toEqual({ route, result: undefined });
    }
    // The prefix decides, not the allow-list: a path added under it later is guarded as well.
    expect(run('PUT', '/v1/admin/menus/x', {}).result).toBe('403 ORIGIN_REFUSED');
    expect(run('GET', '/v1/admin/menus/x', {}).cache).toBe('no-store');
  });

  it('places every controller route of the admin API under the prefix', () => {
    for (const controller of [
      AdminAuthController,
      StaffController,
      StaffRecoveryController,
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
    ]) {
      const base = Reflect.getMetadata(PATH_METADATA, controller) as string;
      expect('/' + base + '/').toMatch(new RegExp('^' + ADMIN_PREFIX));
    }
  });
});

describe('staff permission and error mapping', () => {
  const context = (role: StaffRole | null, tenantId: string | null = randomUUID()) => ({
    sessionId: randomUUID(),
    userId: randomUUID(),
    tenantId,
    role,
  });
  const code = (fn: () => void) => {
    try {
      fn();
      return null;
    } catch (error) {
      return error instanceof ApiError ? `${error.status} ${error.code}` : error;
    }
  };

  it('requires a selected tenant and a role that may perform the action', () => {
    expect(code(() => requirePermission(context('OWNER', null), 'catalog.read'))).toBe(
      '403 TENANT_REQUIRED',
    );
    for (const role of STAFF_ROLES)
      for (const action of STAFF_ACTIONS)
        expect({ role, action, r: code(() => requirePermission(context(role), action)) }).toEqual({
          role,
          action,
          r: can(role, action) ? null : '403 PERMISSION_DENIED',
        });
  });

  it.each([
    [{ code: '42501' }, '403 PERMISSION_DENIED'],
    [{ code: '42501', constraint: 'memberships_not_self' }, '403 PERMISSION_DENIED'],
    [{ code: '23514', constraint: 'memberships_last_owner' }, '409 LAST_OWNER'],
    [{ code: '23514', constraint: 'areas_branch_fixed' }, '409 BRANCH_FIXED'],
    [{ code: '23514', constraint: 'service_points_branch_fixed' }, '409 BRANCH_FIXED'],
    [
      { code: '23503', constraint: 'service_points_tenant_id_branch_id_area_id_fkey' },
      '409 AREA_BRANCH_MISMATCH',
    ],
    [{ code: '23514', constraint: 'branches_currency_open_visit' }, '409 CURRENCY_LOCKED'],
    [{ code: '23514', constraint: 'branches_currency_read_committed' }, '409 TRY_AGAIN'],
    [{ code: '23514', constraint: 'option_groups_select_range' }, '409 OPTION_RANGE_INVALID'],
    [{ code: '23514', constraint: 'menu_choice_overrides_some' }, '400 INVALID_REQUEST'],
    [{ code: '23514', constraint: 'memberships_version' }, '412 VERSION_MISMATCH'],
    [{ code: '23505', constraint: 'invitations_member' }, '409 ALREADY_MEMBER'],
    [{ code: '23505', constraint: 'memberships_active' }, '409 ALREADY_MEMBER'],
    [{ code: '23505', constraint: 'invitations_sign_in_required' }, '409 SIGN_IN_REQUIRED'],
    [{ code: '54000', constraint: 'invitations_limit' }, '409 INVITATION_LIMIT'],
    [{ code: '23505', constraint: 'staff_users_email_exists' }, '409 ACCOUNT_EXISTS'],
    [{ code: '23502', constraint: 'invitations_password_required' }, '422 PASSWORD_REQUIRED'],
    // A required value sent as NULL (e.g. create_station without a name).
    [{ code: '23502' }, '400 INVALID_REQUEST'],
    // Operations constraints (0009_operations.sql, 0010_operations_api.sql).
    [{ code: '23514', constraint: 'rounds_version' }, '412 VERSION_MISMATCH'],
    [{ code: '23514', constraint: 'tickets_version' }, '412 VERSION_MISMATCH'],
    [{ code: '23514', constraint: 'service_calls_version' }, '412 VERSION_MISMATCH'],
    [{ code: '23514', constraint: 'visits_version' }, '412 VERSION_MISMATCH'],
    [{ code: '23514', constraint: 'stations_version' }, '412 VERSION_MISMATCH'],
    [{ code: '23514', constraint: 'rounds_transition' }, '409 INVALID_TRANSITION'],
    [{ code: '23514', constraint: 'tickets_transition' }, '409 INVALID_TRANSITION'],
    [{ code: '23514', constraint: 'service_calls_transition' }, '409 INVALID_TRANSITION'],
    [{ code: '23514', constraint: 'operations_read_committed' }, '409 TRY_AGAIN'],
    [{ code: '22023', constraint: 'operations_version_required' }, '428 VERSION_REQUIRED'],
    [{ code: '22023', constraint: 'operations_reason_required' }, '422 REASON_REQUIRED'],
    [{ code: '22023', constraint: 'operations_reason_length' }, '422 REASON_TOO_LONG'],
    [{ code: '22023', constraint: 'operations_reference' }, '422 INVALID_REFERENCE'],
    [{ code: '22023', constraint: 'round_settlements_method' }, '422 INVALID_METHOD'],
    [{ code: '23514', constraint: 'round_settlements_room_charge' }, '409 ROOM_CHARGE'],
    [{ code: '23514', constraint: 'round_settlements_amount' }, '409 AMOUNT_MISMATCH'],
    [{ code: '23514', constraint: 'round_settlements_nothing_due' }, '409 NOTHING_DUE'],
    [
      { code: '23514', constraint: 'round_settlements_payment_in_progress' },
      '409 PAYMENT_IN_PROGRESS',
    ],
    [{ code: '23514', constraint: 'ticket_items_voided' }, '409 ALREADY_VOIDED'],
    [{ code: '23514', constraint: 'visits_busy' }, '409 VISIT_BUSY'],
    [{ code: '23514', constraint: 'visits_closed' }, '409 VISIT_CLOSED'],
    [{ code: '23514', constraint: 'visits_close_reason' }, '422 REASON_REQUIRED'],
    [{ code: '22023', constraint: 'visits_staff_mode' }, '400 INVALID_REQUEST'],
    [{ code: '23505', constraint: 'visits_one_open' }, '409 VISIT_OPEN'],
    [{ code: '23514', constraint: 'visits_live_point' }, '409 PARENT_ARCHIVED'],
    [{ code: '22023', constraint: 'branch_stock_outs_until' }, '400 INVALID_REQUEST'],
    [{ code: '23505', constraint: 'stations_name' }, '409 NAME_TAKEN'],
    [{ code: '23514', constraint: 'stations_limit' }, '409 STATION_LIMIT'],
    [{ code: '23514', constraint: 'stations_name_text' }, '400 INVALID_REQUEST'],
    [{ code: '23514', constraint: 'stations_position' }, '400 INVALID_REQUEST'],
    [{ code: '23514', constraint: 'station_routes_routing_key' }, '400 INVALID_REQUEST'],
    [{ code: '23514', constraint: 'rounds_released_without_lines' }, '500 INTERNAL'],
    [{ code: '23514', constraint: 'stations_live_branch' }, '409 PARENT_ARCHIVED'],
    [{ code: '23514', constraint: 'stations_routed' }, '409 STATION_ROUTED'],
    [{ code: '23514', constraint: 'stations_busy' }, '409 STATION_BUSY'],
    [{ code: '23514', constraint: 'stations_branch_fixed' }, '409 BRANCH_FIXED'],
    [{ code: '23514', constraint: 'station_routes_default' }, '409 DEFAULT_ROUTE'],
    [{ code: '23514', constraint: 'station_routes_live_station' }, '409 PARENT_ARCHIVED'],
    [{ code: '22023', constraint: 'feed_read_range' }, '400 INVALID_REQUEST'],
    [{ code: '23505', constraint: 'brands_pkey' }, '409 CONFLICT'],
    [{ code: '23503' }, '409 CONFLICT'],
    [{ code: '22P02' }, '400 INVALID_REQUEST'],
    [{ code: '40001' }, '409 TRY_AGAIN'],
    [{ code: '40P01' }, '409 TRY_AGAIN'],
    [{ code: '55P03' }, '409 TRY_AGAIN'],
    // statement_timeout: the transaction rolled back; try again shortly.
    [{ code: '57014' }, '503 TRY_AGAIN'],
  ])('maps SQLSTATE %o to %s', (error, expected) => {
    const mapped = staffError(Object.assign(new Error('db'), error));
    expect(mapped instanceof ApiError ? `${mapped.status} ${mapped.code}` : mapped).toBe(expected);
  });

  it('maps every PAYMENT_ERRORS constraint to its contract status/code and keeps service-only errors 500', () => {
    for (const [constraint, expected] of Object.entries(PAYMENT_ERRORS)) {
      const mapped = staffError(Object.assign(new Error('db'), { code: '23514', constraint }));
      expect(mapped).toBeInstanceOf(ApiError);
      expect({
        constraint,
        status: (mapped as ApiError).status,
        code: (mapped as ApiError).code,
      }).toEqual({ constraint, status: expected.status, code: expected.code });
    }
    for (const constraint of [
      'payments_claim',
      'payments_window',
      'payments_outcome',
      'payments_event',
      'refunds_outcome',
      'payments_platform_switch',
      'payment_events_outcome',
    ]) {
      const mapped = staffError(Object.assign(new Error('db'), { code: '22023', constraint }));
      expect(mapped).toBeInstanceOf(ApiError);
      expect({
        constraint,
        status: (mapped as ApiError).status,
        code: (mapped as ApiError).code,
      }).toEqual({ constraint, status: 500, code: 'INTERNAL' });
    }
  });

  it('leaves other errors as they are, so they become 500 INTERNAL', () => {
    for (const error of [new Error('x'), Object.assign(new Error('y'), { code: 'XX000' })])
      expect(staffError(error)).toBe(error);
  });

  it('answers a versioned write: one row, else 412 when the row exists, else 404', () => {
    expect(code(() => expectOneRow(1, true))).toBeNull();
    expect(code(() => expectOneRow(0, true))).toBe('412 VERSION_MISMATCH');
    expect(code(() => expectOneRow(0, false))).toBe('404 NOT_FOUND');
  });
});

describe('derivations', () => {
  it('run at most `concurrency` at once and refuse beyond the queue', async () => {
    let running = 0;
    let peak = 0;
    const releases: (() => void)[] = [];
    const derivations = new Derivations({ concurrency: 2, queue: 2 }, async () => {
      running++;
      peak = Math.max(peak, running);
      await new Promise<void>((resolve) => releases.push(resolve));
      running--;
      return Buffer.alloc(32);
    });
    const kdf = { logN: 10, r: 8, p: 1 };
    const started = Array.from({ length: 4 }, () => derivations.run('p', Buffer.alloc(16), kdf));
    await expect(derivations.run('p', Buffer.alloc(16), kdf)).rejects.toMatchObject({
      status: 429,
      code: 'RATE_LIMITED',
    });
    while (releases.length || running) {
      releases.shift()?.();
      await new Promise((resolve) => setImmediate(resolve));
    }
    await Promise.all(started);
    expect(peak).toBe(2);
    // The slots are free again.
    const after = derivations.run('p', Buffer.alloc(16), kdf);
    await new Promise((resolve) => setImmediate(resolve));
    releases.shift()?.();
    await expect(after).resolves.toHaveLength(32);
  });
});
