import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Catch, type ArgumentsHost, type ExceptionFilter } from '@nestjs/common';
import { isQrToken } from '@qr/database';
import { fromBodyParserError, toErrorResponse } from './error-response.js';
import { ApiError } from './errors.js';
import { sha256Hex } from './hash.js';
import { describeError, type LogSink } from './logging.js';

export const REQUEST_ID_HEADER = 'X-Request-Id';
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
const ROUTES: readonly (readonly [string, RegExp, string])[] = [
  ['GET', /^\/v1\/q\/([^/]+)\/menu$/, '/v1/q/:token/menu'],
  ['POST', /^\/v1\/q\/([^/]+)\/sessions$/, '/v1/q/:token/sessions'],
  ['POST', /^\/v1\/q\/([^/]+)\/orders$/, '/v1/q/:token/orders'],
  ['GET', /^\/v1\/q\/([^/]+)\/orders\/[^/]+$/, '/v1/q/:token/orders/:id'],
  ['GET', /^\/healthz$/, '/healthz'],
  ['GET', /^\/readyz$/, '/readyz'],
];

export const UNMATCHED_ROUTE = 'UNMATCHED';

export interface LoggedRoute {
  readonly route: string;
  /**
   * First 12 hex characters of the SHA-256 of the QR token, for correlating the requests of one
   * point. Present only for well-formed tokens on known routes.
   */
  readonly point?: string;
}

/** Maps a request to the route template that is safe to log. The query string never counts. */
export function loggedRoute(method: string | undefined, url: string | undefined): LoggedRoute {
  const path = (url ?? '').split('?')[0] ?? '';
  // The router answers HEAD with the GET handler.
  const wanted = method === 'HEAD' ? 'GET' : method;
  for (const [verb, pattern, route] of ROUTES) {
    if (verb !== wanted) continue;
    const match = pattern.exec(path);
    if (!match) continue;
    const token = match[1];
    return token !== undefined && isQrToken(token)
      ? { route, point: sha256Hex(token).slice(0, 12) }
      : { route };
  }
  return { route: UNMATCHED_ROUTE };
}

function requestIdOf(res: ServerResponse): string | undefined {
  const id = res.getHeader(REQUEST_ID_HEADER);
  return typeof id === 'string' ? id : undefined;
}

type Next = (error?: unknown) => void;

/** Assigns the correlation id and writes one structured line when the response ends. */
export function requestLogger(log: LogSink) {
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
  if (loggedRoute(req.method, req.url).route === UNMATCHED_ROUTE)
    next(new ApiError(404, 'NOT_FOUND'));
  else next();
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
