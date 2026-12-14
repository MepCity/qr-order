import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Catch, type ArgumentsHost, type ExceptionFilter } from '@nestjs/common';
import { isQrToken } from '@qr/database';
import type { AdminLimit } from './admin/admin-limits.js';
import { fromBodyParserError, toErrorResponse } from './error-response.js';
import { ApiError } from './errors.js';
import { sha256Hex } from './hash.js';
import { describeError, type LogSink } from './logging.js';
import type { GuestLimit, RateLimits } from './rate-limit/rate-limits.js';

export const REQUEST_ID_HEADER = 'X-Request-Id';
/** Every staff route lives under this prefix; admin/admin-http.ts guards it as a whole. */
export const ADMIN_PREFIX = '/v1/admin/';
const safeRequestId = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** Accepts a caller-supplied correlation id only if it cannot corrupt logs or headers. */
export function resolveRequestId(inbound: string | string[] | undefined): string {
  return typeof inbound === 'string' && safeRequestId.test(inbound) ? inbound : randomUUID();
}

/**
 * The routes the API serves: an allow-list, case-sensitive and without trailing-slash or
 * empty-segment variants. It is the single source of truth for two things: exactRoutes refuses
 * every other path before the framework router sees it, and the request log names the route
 * template, never the path (a QR token is a bearer credential for its point). Anything else is
 * logged as UNMATCHED, so an unusual spelling of a path (`/V1/Q/…`, `//v1/q/…`, an encoded
 * slash) can neither be served nor leak what it carries.
 */
const ROUTES: readonly Route[] = [
  { verb: 'GET', pattern: /^\/v1\/q\/([^/]+)\/menu$/, route: '/v1/q/:token/menu', limit: 'guest' },
  {
    verb: 'POST',
    pattern: /^\/v1\/q\/([^/]+)\/sessions$/,
    route: '/v1/q/:token/sessions',
    limit: 'session',
  },
  {
    verb: 'POST',
    pattern: /^\/v1\/q\/([^/]+)\/orders$/,
    route: '/v1/q/:token/orders',
    limit: 'guest',
  },
  {
    verb: 'GET',
    pattern: /^\/v1\/q\/([^/]+)\/orders\/[^/]+$/,
    route: '/v1/q/:token/orders/:id',
    limit: 'guest',
  },
  {
    verb: 'GET',
    pattern: /^\/v1\/q\/([^/]+)\/rounds$/,
    route: '/v1/q/:token/rounds',
    limit: 'guest',
  },
  {
    verb: 'POST',
    pattern: /^\/v1\/q\/([^/]+)\/rounds\/[^/]+\/withdraw$/,
    route: '/v1/q/:token/rounds/:id/withdraw',
    limit: 'guest',
  },
  {
    verb: 'POST',
    pattern: /^\/v1\/q\/([^/]+)\/calls$/,
    route: '/v1/q/:token/calls',
    limit: 'calls',
  },
  {
    verb: 'DELETE',
    pattern: /^\/v1\/q\/([^/]+)\/calls\/[^/]+$/,
    route: '/v1/q/:token/calls/:id',
    limit: 'calls',
  },
  // Online payments (G2b): guest bill, start, status, cancel.
  {
    verb: 'GET',
    pattern: /^\/v1\/q\/([^/]+)\/bill$/,
    route: '/v1/q/:token/bill',
    limit: 'guest',
  },
  {
    verb: 'POST',
    pattern: /^\/v1\/q\/([^/]+)\/payments$/,
    route: '/v1/q/:token/payments',
    limit: 'guest',
  },
  {
    verb: 'GET',
    pattern: /^\/v1\/q\/([^/]+)\/payments\/[^/]+$/,
    route: '/v1/q/:token/payments/:id',
    limit: 'guest',
  },
  {
    verb: 'POST',
    pattern: /^\/v1\/q\/([^/]+)\/payments\/[^/]+\/cancel$/,
    route: '/v1/q/:token/payments/:id/cancel',
    limit: 'guest',
  },
  // Provider browser return (G2b): return code only, no QR token in URL.
  {
    verb: 'GET',
    pattern: /^\/v1\/pay\/[^/]+$/,
    route: '/v1/pay/:returnCode',
    payReturn: true,
  },
  {
    verb: 'POST',
    pattern: /^\/v1\/pay\/[^/]+$/,
    route: '/v1/pay/:returnCode',
    payReturn: true,
  },
  // Admin routes carry no token in the path: the session is the cookie. Ids are not captured.
  // Every route under ADMIN_PREFIX is in the admin limit family unless it names another one.
  {
    verb: 'POST',
    pattern: /^\/v1\/admin\/auth\/login$/,
    route: '/v1/admin/auth/login',
    admin: 'login',
  },
  {
    verb: 'POST',
    pattern: /^\/v1\/admin\/auth\/logout$/,
    route: '/v1/admin/auth/logout',
  },
  { verb: 'GET', pattern: /^\/v1\/admin\/auth\/me$/, route: '/v1/admin/auth/me' },
  {
    verb: 'POST',
    pattern: /^\/v1\/admin\/auth\/tenant$/,
    route: '/v1/admin/auth/tenant',
  },
  {
    verb: 'GET',
    pattern: /^\/v1\/admin\/auth\/sessions$/,
    route: '/v1/admin/auth/sessions',
  },
  {
    verb: 'DELETE',
    pattern: /^\/v1\/admin\/auth\/sessions$/,
    route: '/v1/admin/auth/sessions',
  },
  {
    verb: 'DELETE',
    pattern: /^\/v1\/admin\/auth\/sessions\/[^/]+$/,
    route: '/v1/admin/auth/sessions/:id',
  },
  // Two derivations per request: counted with the logins.
  {
    verb: 'POST',
    pattern: /^\/v1\/admin\/auth\/password$/,
    route: '/v1/admin/auth/password',
    admin: 'login',
  },
  // Structure management (K2): brands, branches, areas, points, QR links and settings.
  // Without a session: invitation and password reset steps (admin/staff-recovery.ts).
  {
    verb: 'POST',
    pattern: /^\/v1\/admin\/auth\/invitations\/inspect$/,
    route: '/v1/admin/auth/invitations/inspect',
    admin: 'login',
  },
  {
    verb: 'POST',
    pattern: /^\/v1\/admin\/auth\/invitations\/accept$/,
    route: '/v1/admin/auth/invitations/accept',
    admin: 'login',
  },
  {
    verb: 'POST',
    pattern: /^\/v1\/admin\/auth\/password-reset\/request$/,
    route: '/v1/admin/auth/password-reset/request',
    admin: 'login',
  },
  {
    verb: 'POST',
    pattern: /^\/v1\/admin\/auth\/password-reset\/confirm$/,
    route: '/v1/admin/auth/password-reset/confirm',
    admin: 'login',
  },
  { verb: 'GET', pattern: /^\/v1\/admin\/staff$/, route: '/v1/admin/staff' },
  { verb: 'GET', pattern: /^\/v1\/admin\/staff\/[^/]+$/, route: '/v1/admin/staff/:id' },
  { verb: 'PATCH', pattern: /^\/v1\/admin\/staff\/[^/]+$/, route: '/v1/admin/staff/:id' },
  {
    verb: 'POST',
    pattern: /^\/v1\/admin\/staff\/[^/]+\/revoke$/,
    route: '/v1/admin/staff/:id/revoke',
  },
  { verb: 'GET', pattern: /^\/v1\/admin\/invitations$/, route: '/v1/admin/invitations' },
  { verb: 'POST', pattern: /^\/v1\/admin\/invitations$/, route: '/v1/admin/invitations' },
  {
    verb: 'POST',
    pattern: /^\/v1\/admin\/invitations\/join$/,
    route: '/v1/admin/invitations/join',
  },
  {
    verb: 'POST',
    pattern: /^\/v1\/admin\/invitations\/[^/]+\/revoke$/,
    route: '/v1/admin/invitations/:id/revoke',
  },
  { verb: 'GET', pattern: /^\/v1\/admin\/brands$/, route: '/v1/admin/brands' },
  { verb: 'POST', pattern: /^\/v1\/admin\/brands$/, route: '/v1/admin/brands' },
  { verb: 'GET', pattern: /^\/v1\/admin\/brands\/[^/]+$/, route: '/v1/admin/brands/:id' },
  { verb: 'PATCH', pattern: /^\/v1\/admin\/brands\/[^/]+$/, route: '/v1/admin/brands/:id' },
  {
    verb: 'POST',
    pattern: /^\/v1\/admin\/brands\/[^/]+\/archive$/,
    route: '/v1/admin/brands/:id/archive',
  },
  {
    verb: 'POST',
    pattern: /^\/v1\/admin\/brands\/[^/]+\/restore$/,
    route: '/v1/admin/brands/:id/restore',
  },
  { verb: 'GET', pattern: /^\/v1\/admin\/branches$/, route: '/v1/admin/branches' },
  { verb: 'POST', pattern: /^\/v1\/admin\/branches$/, route: '/v1/admin/branches' },
  { verb: 'GET', pattern: /^\/v1\/admin\/branches\/[^/]+$/, route: '/v1/admin/branches/:id' },
  { verb: 'PATCH', pattern: /^\/v1\/admin\/branches\/[^/]+$/, route: '/v1/admin/branches/:id' },
  {
    verb: 'POST',
    pattern: /^\/v1\/admin\/branches\/[^/]+\/archive$/,
    route: '/v1/admin/branches/:id/archive',
  },
  {
    verb: 'POST',
    pattern: /^\/v1\/admin\/branches\/[^/]+\/restore$/,
    route: '/v1/admin/branches/:id/restore',
  },
  { verb: 'GET', pattern: /^\/v1\/admin\/areas$/, route: '/v1/admin/areas' },
  { verb: 'POST', pattern: /^\/v1\/admin\/areas$/, route: '/v1/admin/areas' },
  { verb: 'GET', pattern: /^\/v1\/admin\/areas\/[^/]+$/, route: '/v1/admin/areas/:id' },
  { verb: 'PATCH', pattern: /^\/v1\/admin\/areas\/[^/]+$/, route: '/v1/admin/areas/:id' },
  {
    verb: 'POST',
    pattern: /^\/v1\/admin\/areas\/[^/]+\/archive$/,
    route: '/v1/admin/areas/:id/archive',
  },
  {
    verb: 'POST',
    pattern: /^\/v1\/admin\/areas\/[^/]+\/restore$/,
    route: '/v1/admin/areas/:id/restore',
  },
  { verb: 'GET', pattern: /^\/v1\/admin\/points$/, route: '/v1/admin/points' },
  { verb: 'POST', pattern: /^\/v1\/admin\/points$/, route: '/v1/admin/points' },
  { verb: 'GET', pattern: /^\/v1\/admin\/points\/[^/]+$/, route: '/v1/admin/points/:id' },
  { verb: 'PATCH', pattern: /^\/v1\/admin\/points\/[^/]+$/, route: '/v1/admin/points/:id' },
  {
    verb: 'POST',
    pattern: /^\/v1\/admin\/points\/[^/]+\/archive$/,
    route: '/v1/admin/points/:id/archive',
  },
  {
    verb: 'POST',
    pattern: /^\/v1\/admin\/points\/[^/]+\/restore$/,
    route: '/v1/admin/points/:id/restore',
  },
  {
    verb: 'GET',
    pattern: /^\/v1\/admin\/points\/[^/]+\/qr-links$/,
    route: '/v1/admin/points/:id/qr-links',
  },
  {
    verb: 'POST',
    pattern: /^\/v1\/admin\/points\/[^/]+\/qr-links$/,
    route: '/v1/admin/points/:id/qr-links',
  },
  {
    verb: 'POST',
    pattern: /^\/v1\/admin\/qr-links\/[^/]+\/revoke$/,
    route: '/v1/admin/qr-links/:id/revoke',
  },
  {
    verb: 'GET',
    pattern: /^\/v1\/admin\/settings\/[^/]+\/[^/]+$/,
    route: '/v1/admin/settings/:scope/:id',
  },
  {
    verb: 'PUT',
    pattern: /^\/v1\/admin\/settings\/[^/]+\/[^/]+$/,
    route: '/v1/admin/settings/:scope/:id',
  },
  // Menu management (K3): products, option groups & choices, menus, sections, items, overrides, bindings.
  { verb: 'GET', pattern: /^\/v1\/admin\/products$/, route: '/v1/admin/products' },
  { verb: 'POST', pattern: /^\/v1\/admin\/products$/, route: '/v1/admin/products' },
  { verb: 'GET', pattern: /^\/v1\/admin\/products\/[^/]+$/, route: '/v1/admin/products/:id' },
  { verb: 'PATCH', pattern: /^\/v1\/admin\/products\/[^/]+$/, route: '/v1/admin/products/:id' },
  {
    verb: 'POST',
    pattern: /^\/v1\/admin\/products\/[^/]+\/archive$/,
    route: '/v1/admin/products/:id/archive',
  },
  {
    verb: 'POST',
    pattern: /^\/v1\/admin\/products\/[^/]+\/restore$/,
    route: '/v1/admin/products/:id/restore',
  },
  {
    verb: 'GET',
    pattern: /^\/v1\/admin\/products\/[^/]+\/option-groups$/,
    route: '/v1/admin/products/:id/option-groups',
  },
  {
    verb: 'PUT',
    pattern: /^\/v1\/admin\/products\/[^/]+\/option-groups$/,
    route: '/v1/admin/products/:id/option-groups',
  },
  { verb: 'GET', pattern: /^\/v1\/admin\/option-groups$/, route: '/v1/admin/option-groups' },
  { verb: 'POST', pattern: /^\/v1\/admin\/option-groups$/, route: '/v1/admin/option-groups' },
  {
    verb: 'GET',
    pattern: /^\/v1\/admin\/option-groups\/[^/]+$/,
    route: '/v1/admin/option-groups/:id',
  },
  {
    verb: 'PATCH',
    pattern: /^\/v1\/admin\/option-groups\/[^/]+$/,
    route: '/v1/admin/option-groups/:id',
  },
  {
    verb: 'POST',
    pattern: /^\/v1\/admin\/option-groups\/[^/]+\/archive$/,
    route: '/v1/admin/option-groups/:id/archive',
  },
  {
    verb: 'POST',
    pattern: /^\/v1\/admin\/option-groups\/[^/]+\/restore$/,
    route: '/v1/admin/option-groups/:id/restore',
  },
  {
    verb: 'GET',
    pattern: /^\/v1\/admin\/option-groups\/[^/]+\/choices$/,
    route: '/v1/admin/option-groups/:groupId/choices',
  },
  {
    verb: 'POST',
    pattern: /^\/v1\/admin\/option-groups\/[^/]+\/choices$/,
    route: '/v1/admin/option-groups/:groupId/choices',
  },
  {
    verb: 'PUT',
    pattern: /^\/v1\/admin\/option-groups\/[^/]+\/choices\/order$/,
    route: '/v1/admin/option-groups/:groupId/choices/order',
  },
  {
    verb: 'GET',
    pattern: /^\/v1\/admin\/option-groups\/[^/]+\/choices\/[^/]+$/,
    route: '/v1/admin/option-groups/:groupId/choices/:choiceId',
  },
  {
    verb: 'PATCH',
    pattern: /^\/v1\/admin\/option-groups\/[^/]+\/choices\/[^/]+$/,
    route: '/v1/admin/option-groups/:groupId/choices/:choiceId',
  },
  {
    verb: 'POST',
    pattern: /^\/v1\/admin\/option-groups\/[^/]+\/choices\/[^/]+\/archive$/,
    route: '/v1/admin/option-groups/:groupId/choices/:choiceId/archive',
  },
  {
    verb: 'POST',
    pattern: /^\/v1\/admin\/option-groups\/[^/]+\/choices\/[^/]+\/restore$/,
    route: '/v1/admin/option-groups/:groupId/choices/:choiceId/restore',
  },
  { verb: 'GET', pattern: /^\/v1\/admin\/menus$/, route: '/v1/admin/menus' },
  { verb: 'POST', pattern: /^\/v1\/admin\/menus$/, route: '/v1/admin/menus' },
  { verb: 'GET', pattern: /^\/v1\/admin\/menus\/[^/]+$/, route: '/v1/admin/menus/:id' },
  { verb: 'PATCH', pattern: /^\/v1\/admin\/menus\/[^/]+$/, route: '/v1/admin/menus/:id' },
  {
    verb: 'POST',
    pattern: /^\/v1\/admin\/menus\/[^/]+\/archive$/,
    route: '/v1/admin/menus/:id/archive',
  },
  {
    verb: 'POST',
    pattern: /^\/v1\/admin\/menus\/[^/]+\/restore$/,
    route: '/v1/admin/menus/:id/restore',
  },
  {
    verb: 'GET',
    pattern: /^\/v1\/admin\/menus\/[^/]+\/sections$/,
    route: '/v1/admin/menus/:menuId/sections',
  },
  {
    verb: 'POST',
    pattern: /^\/v1\/admin\/menus\/[^/]+\/sections$/,
    route: '/v1/admin/menus/:menuId/sections',
  },
  {
    verb: 'PUT',
    pattern: /^\/v1\/admin\/menus\/[^/]+\/sections\/order$/,
    route: '/v1/admin/menus/:menuId/sections/order',
  },
  {
    verb: 'GET',
    pattern: /^\/v1\/admin\/menus\/[^/]+\/sections\/[^/]+$/,
    route: '/v1/admin/menus/:menuId/sections/:sectionId',
  },
  {
    verb: 'PATCH',
    pattern: /^\/v1\/admin\/menus\/[^/]+\/sections\/[^/]+$/,
    route: '/v1/admin/menus/:menuId/sections/:sectionId',
  },
  {
    verb: 'POST',
    pattern: /^\/v1\/admin\/menus\/[^/]+\/sections\/[^/]+\/archive$/,
    route: '/v1/admin/menus/:menuId/sections/:sectionId/archive',
  },
  {
    verb: 'POST',
    pattern: /^\/v1\/admin\/menus\/[^/]+\/sections\/[^/]+\/restore$/,
    route: '/v1/admin/menus/:menuId/sections/:sectionId/restore',
  },
  {
    verb: 'GET',
    pattern: /^\/v1\/admin\/menus\/[^/]+\/sections\/[^/]+\/items$/,
    route: '/v1/admin/menus/:menuId/sections/:sectionId/items',
  },
  {
    verb: 'POST',
    pattern: /^\/v1\/admin\/menus\/[^/]+\/sections\/[^/]+\/items$/,
    route: '/v1/admin/menus/:menuId/sections/:sectionId/items',
  },
  {
    verb: 'PUT',
    pattern: /^\/v1\/admin\/menus\/[^/]+\/sections\/[^/]+\/items\/order$/,
    route: '/v1/admin/menus/:menuId/sections/:sectionId/items/order',
  },
  {
    verb: 'GET',
    pattern: /^\/v1\/admin\/menus\/[^/]+\/items\/[^/]+$/,
    route: '/v1/admin/menus/:menuId/items/:productId',
  },
  {
    verb: 'PATCH',
    pattern: /^\/v1\/admin\/menus\/[^/]+\/items\/[^/]+$/,
    route: '/v1/admin/menus/:menuId/items/:productId',
  },
  {
    verb: 'POST',
    pattern: /^\/v1\/admin\/menus\/[^/]+\/items\/[^/]+\/archive$/,
    route: '/v1/admin/menus/:menuId/items/:productId/archive',
  },
  {
    verb: 'POST',
    pattern: /^\/v1\/admin\/menus\/[^/]+\/items\/[^/]+\/restore$/,
    route: '/v1/admin/menus/:menuId/items/:productId/restore',
  },
  {
    verb: 'GET',
    pattern: /^\/v1\/admin\/menus\/[^/]+\/choice-overrides$/,
    route: '/v1/admin/menus/:menuId/choice-overrides',
  },
  {
    verb: 'GET',
    pattern: /^\/v1\/admin\/menus\/[^/]+\/choice-overrides\/[^/]+\/[^/]+$/,
    route: '/v1/admin/menus/:menuId/choice-overrides/:groupId/:choiceId',
  },
  {
    verb: 'PUT',
    pattern: /^\/v1\/admin\/menus\/[^/]+\/choice-overrides\/[^/]+\/[^/]+$/,
    route: '/v1/admin/menus/:menuId/choice-overrides/:groupId/:choiceId',
  },
  {
    verb: 'DELETE',
    pattern: /^\/v1\/admin\/menus\/[^/]+\/choice-overrides\/[^/]+\/[^/]+$/,
    route: '/v1/admin/menus/:menuId/choice-overrides/:groupId/:choiceId',
  },
  { verb: 'GET', pattern: /^\/v1\/admin\/menu-bindings$/, route: '/v1/admin/menu-bindings' },
  {
    verb: 'GET',
    pattern: /^\/v1\/admin\/menu-bindings\/[^/]+\/[^/]+$/,
    route: '/v1/admin/menu-bindings/:scope/:id',
  },
  {
    verb: 'PUT',
    pattern: /^\/v1\/admin\/menu-bindings\/[^/]+\/[^/]+$/,
    route: '/v1/admin/menu-bindings/:scope/:id',
  },
  {
    verb: 'DELETE',
    pattern: /^\/v1\/admin\/menu-bindings\/[^/]+\/[^/]+$/,
    route: '/v1/admin/menu-bindings/:scope/:id',
  },
  { verb: 'GET', pattern: /^\/v1\/admin\/audit$/, route: '/v1/admin/audit' },
  // Operations (E2): stations, routes, stock-outs, boards, rounds, tickets, visits, calls, feed & stream.
  {
    verb: 'GET',
    pattern: /^\/v1\/admin\/branches\/[^/]+\/stations$/,
    route: '/v1/admin/branches/:id/stations',
  },
  {
    verb: 'POST',
    pattern: /^\/v1\/admin\/branches\/[^/]+\/stations$/,
    route: '/v1/admin/branches/:id/stations',
  },
  { verb: 'PATCH', pattern: /^\/v1\/admin\/stations\/[^/]+$/, route: '/v1/admin/stations/:id' },
  {
    verb: 'POST',
    pattern: /^\/v1\/admin\/stations\/[^/]+\/archive$/,
    route: '/v1/admin/stations/:id/archive',
  },
  {
    verb: 'PUT',
    pattern: /^\/v1\/admin\/branches\/[^/]+\/station-routes$/,
    route: '/v1/admin/branches/:id/station-routes',
  },
  {
    verb: 'DELETE',
    pattern: /^\/v1\/admin\/branches\/[^/]+\/station-routes$/,
    route: '/v1/admin/branches/:id/station-routes',
  },
  {
    verb: 'PUT',
    pattern: /^\/v1\/admin\/branches\/[^/]+\/stock-outs\/[^/]+$/,
    route: '/v1/admin/branches/:id/stock-outs/:productId',
  },
  {
    verb: 'DELETE',
    pattern: /^\/v1\/admin\/branches\/[^/]+\/stock-outs\/[^/]+$/,
    route: '/v1/admin/branches/:id/stock-outs/:productId',
  },
  {
    verb: 'GET',
    pattern: /^\/v1\/admin\/branches\/[^/]+\/board$/,
    route: '/v1/admin/branches/:id/board',
  },
  {
    verb: 'GET',
    pattern: /^\/v1\/admin\/branches\/[^/]+\/pass$/,
    route: '/v1/admin/branches/:id/pass',
  },
  {
    verb: 'GET',
    pattern: /^\/v1\/admin\/branches\/[^/]+\/inbox$/,
    route: '/v1/admin/branches/:id/inbox',
  },
  {
    verb: 'GET',
    pattern: /^\/v1\/admin\/branches\/[^/]+\/feed$/,
    route: '/v1/admin/branches/:id/feed',
  },
  {
    verb: 'GET',
    pattern: /^\/v1\/admin\/branches\/[^/]+\/stream$/,
    route: '/v1/admin/branches/:id/stream',
  },
  {
    verb: 'POST',
    pattern: /^\/v1\/admin\/rounds\/[^/]+\/accept$/,
    route: '/v1/admin/rounds/:id/accept',
  },
  {
    verb: 'POST',
    pattern: /^\/v1\/admin\/rounds\/[^/]+\/reject$/,
    route: '/v1/admin/rounds/:id/reject',
  },
  {
    verb: 'POST',
    pattern: /^\/v1\/admin\/rounds\/[^/]+\/cancel$/,
    route: '/v1/admin/rounds/:id/cancel',
  },
  {
    verb: 'POST',
    pattern: /^\/v1\/admin\/rounds\/[^/]+\/settlement$/,
    route: '/v1/admin/rounds/:id/settlement',
  },
  {
    verb: 'POST',
    pattern: /^\/v1\/admin\/rounds\/[^/]+\/room-approval$/,
    route: '/v1/admin/rounds/:id/room-approval',
  },
  {
    verb: 'POST',
    pattern: /^\/v1\/admin\/tickets\/[^/]+\/advance$/,
    route: '/v1/admin/tickets/:id/advance',
  },
  {
    verb: 'POST',
    pattern: /^\/v1\/admin\/tickets\/[^/]+\/revert$/,
    route: '/v1/admin/tickets/:id/revert',
  },
  {
    verb: 'POST',
    pattern: /^\/v1\/admin\/tickets\/[^/]+\/cancel$/,
    route: '/v1/admin/tickets/:id/cancel',
  },
  {
    verb: 'POST',
    pattern: /^\/v1\/admin\/tickets\/[^/]+\/items\/[^/]+\/void$/,
    route: '/v1/admin/tickets/:id/items/:itemNo/void',
  },
  {
    verb: 'GET',
    pattern: /^\/v1\/admin\/branches\/[^/]+\/visits$/,
    route: '/v1/admin/branches/:id/visits',
  },
  { verb: 'GET', pattern: /^\/v1\/admin\/visits\/[^/]+$/, route: '/v1/admin/visits/:id' },
  {
    verb: 'POST',
    pattern: /^\/v1\/admin\/points\/[^/]+\/visits$/,
    route: '/v1/admin/points/:id/visits',
  },
  {
    verb: 'POST',
    pattern: /^\/v1\/admin\/visits\/[^/]+\/close$/,
    route: '/v1/admin/visits/:id/close',
  },
  {
    verb: 'POST',
    pattern: /^\/v1\/admin\/calls\/[^/]+\/acknowledge$/,
    route: '/v1/admin/calls/:id/acknowledge',
  },
  {
    verb: 'POST',
    pattern: /^\/v1\/admin\/calls\/[^/]+\/done$/,
    route: '/v1/admin/calls/:id/done',
  },
  // Online payments (G2b): payment account, payments, refunds, day report, reconciliation findings.
  {
    verb: 'GET',
    pattern: /^\/v1\/admin\/payment-account$/,
    route: '/v1/admin/payment-account',
  },
  {
    verb: 'PUT',
    pattern: /^\/v1\/admin\/payment-account$/,
    route: '/v1/admin/payment-account',
  },
  {
    verb: 'POST',
    pattern: /^\/v1\/admin\/payment-account\/disable$/,
    route: '/v1/admin/payment-account/disable',
  },
  {
    verb: 'GET',
    pattern: /^\/v1\/admin\/branches\/[^/]+\/payments$/,
    route: '/v1/admin/branches/:id/payments',
  },
  {
    verb: 'GET',
    pattern: /^\/v1\/admin\/payments\/[^/]+$/,
    route: '/v1/admin/payments/:id',
  },
  {
    verb: 'POST',
    pattern: /^\/v1\/admin\/payments\/[^/]+\/refunds$/,
    route: '/v1/admin/payments/:id/refunds',
  },
  {
    verb: 'POST',
    pattern: /^\/v1\/admin\/rounds\/[^/]+\/manual-refund$/,
    route: '/v1/admin/rounds/:id/manual-refund',
  },
  {
    verb: 'POST',
    pattern: /^\/v1\/admin\/refunds\/[^/]+\/resolve$/,
    route: '/v1/admin/refunds/:id/resolve',
  },
  {
    verb: 'GET',
    pattern: /^\/v1\/admin\/branches\/[^/]+\/refunds$/,
    route: '/v1/admin/branches/:id/refunds',
  },
  {
    verb: 'GET',
    pattern: /^\/v1\/admin\/branches\/[^/]+\/day-report$/,
    route: '/v1/admin/branches/:id/day-report',
  },
  {
    verb: 'GET',
    pattern: /^\/v1\/admin\/branches\/[^/]+\/day-report\.csv$/,
    route: '/v1/admin/branches/:id/day-report.csv',
  },
  {
    verb: 'GET',
    pattern: /^\/v1\/admin\/findings$/,
    route: '/v1/admin/findings',
  },
  // Payment providers' notifications (hooks/hooks-http.ts): no token, no admin family, no guest
  // limit; the endpoint applies its own limits and needs no session or Origin.
  {
    verb: 'POST',
    pattern: /^\/v1\/hooks\/payments\/[^/]+$/,
    route: '/v1/hooks/payments/:accountId',
  },
  { verb: 'GET', pattern: /^\/healthz$/, route: '/healthz' },
  { verb: 'GET', pattern: /^\/readyz$/, route: '/readyz' },
];

interface Route {
  readonly verb: string;
  readonly pattern: RegExp;
  readonly route: string;
  /** Guest routes: which rate-limit family applies (see rate-limit/rate-limits.ts). */
  readonly limit?: GuestLimit;
  /** Admin routes: a rate-limit family other than the default `admin` (admin/admin-limits.ts). */
  readonly admin?: AdminLimit;
  /** Payment return routes (`/v1/pay/:returnCode`): rate-limited per client address without a QR token. */
  readonly payReturn?: true;
}

export const UNMATCHED_ROUTE = 'UNMATCHED';

export interface LoggedRoute {
  readonly route: string;
  /**
   * First 12 hex characters of the SHA-256 of the QR token, for correlating the requests of one
   * point. Present only for well-formed tokens on known routes.
   */
  readonly point?: string;
}

export interface MatchedRoute extends LoggedRoute {
  /** The raw token segment of a guest route, exactly as it appears in the path. */
  readonly token?: string;
  readonly limit?: GuestLimit;
  /** Set for every route under ADMIN_PREFIX, and only for those. */
  readonly admin?: AdminLimit;
  readonly payReturn?: true;
}

/** The served routes, for tests that check them all. */
export const SERVED_ROUTES: readonly { readonly verb: string; readonly route: string }[] =
  ROUTES.map(({ verb, route }) => ({ verb, route }));

/** Matches a request against ROUTES. The query string never counts. */
export function matchRoute(method: string | undefined, url: string | undefined): MatchedRoute {
  const path = (url ?? '').split('?')[0] ?? '';
  // The router answers HEAD with the GET handler.
  const wanted = method === 'HEAD' ? 'GET' : method;
  for (const { verb, pattern, route, limit, admin, payReturn } of ROUTES) {
    if (verb !== wanted) continue;
    const match = pattern.exec(path);
    if (!match) continue;
    const token = match[1];
    const family = admin ?? (route.startsWith(ADMIN_PREFIX) ? 'admin' : undefined);
    if (token === undefined) {
      if (family) return { route, admin: family };
      if (payReturn) return { route, payReturn };
      return { route };
    }
    return {
      route,
      token,
      ...(limit ? { limit } : {}),
      ...(isQrToken(token) ? { point: sha256Hex(token).slice(0, 12) } : {}),
    };
  }
  return { route: UNMATCHED_ROUTE };
}

/** Maps a request to the route template that is safe to log. */
export function loggedRoute(method: string | undefined, url: string | undefined): LoggedRoute {
  const { route, point } = matchRoute(method, url);
  return point === undefined ? { route } : { route, point };
}

function requestIdOf(res: ServerResponse): string | undefined {
  const id = res.getHeader(REQUEST_ID_HEADER);
  return typeof id === 'string' ? id : undefined;
}

type Next = (error?: unknown) => void;

/**
 * Assigns the correlation id and writes one structured line when the response ends. `client`
 * classifies where the client address came from (never the address itself).
 */
export function requestLogger(log: LogSink, client?: (req: IncomingMessage) => string) {
  return (req: IncomingMessage, res: ServerResponse, next: Next): void => {
    const started = process.hrtime.bigint();
    const requestId = resolveRequestId(req.headers['x-request-id']);
    // Taken before routing, which may rewrite req.url.
    const route = loggedRoute(req.method, req.url);
    res.setHeader(REQUEST_ID_HEADER, requestId);
    let written = false;
    const write = () => {
      if (written) return;
      written = true;
      log({
        level: 'info',
        event: 'http_request',
        requestId,
        method: req.method,
        ...route,
        ...(client ? { client: client(req) } : {}),
        status: res.statusCode,
        aborted: !res.writableFinished,
        durationMs: Number((process.hrtime.bigint() - started) / 1000n) / 1000,
      });
    };
    res.once('finish', write);
    res.once('close', write);
    next();
  };
}

/**
 * Refuses, with the uniform 404, any request that is not exactly one of ROUTES. Express's own
 * "case sensitive routing" and "strict routing" settings cannot be relied on here: the Nest
 * adapter creates the application router in its constructor, before any setting can be applied,
 * and the router keeps the options it was created with.
 */
export function exactRoutes(req: IncomingMessage, _res: ServerResponse, next: Next): void {
  const { route, token } = matchRoute(req.method, req.url);
  if (route === UNMATCHED_ROUTE) next(new ApiError(404, 'NOT_FOUND'));
  // The router would percent-decode the segment (`%7A…` → `z…`) and serve a token whose raw
  // spelling the log could not correlate. Tokens are base64url: the raw segment must be one.
  else if (token !== undefined && !isQrToken(token)) next(new ApiError(404, 'UNKNOWN_POINT'));
  else next();
}

/**
 * Applies the guest rate limits before the body is parsed, so an over-limit client costs no JSON
 * parsing and no database work. Runs after exactRoutes: the token segment is well formed.
 */
export function guestRateLimit(limits: RateLimits) {
  return (req: IncomingMessage, _res: ServerResponse, next: Next): void => {
    const { limit, token, payReturn } = matchRoute(req.method, req.url);
    if (payReturn) {
      try {
        limits.admitPayReturn(req);
        next();
      } catch (error) {
        next(error);
      }
      return;
    }
    if (limit === undefined || token === undefined) {
      next();
      return;
    }
    void limits.admit(req, limit, token).then(() => next(), next);
  };
}

/** Express error middleware: must keep four parameters to be recognised as one. */
export function bodyParserErrors(
  error: unknown,
  _req: IncomingMessage,
  _res: ServerResponse,
  next: Next,
): void {
  next(fromBodyParserError(error));
}

@Catch()
export class UniformErrorFilter implements ExceptionFilter {
  constructor(private readonly log: LogSink) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse<ServerResponse>();
    const { status, body, retryAfterSeconds, unexpected } = toErrorResponse(exception);
    if (unexpected) {
      this.log({
        level: 'error',
        event: 'unhandled_error',
        requestId: requestIdOf(res),
        error: describeError(exception),
      });
    }
    if (res.headersSent) {
      res.destroy();
      return;
    }
    res.statusCode = status;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    if (retryAfterSeconds !== undefined) res.setHeader('Retry-After', String(retryAfterSeconds));
    res.end(JSON.stringify(body));
  }
}
