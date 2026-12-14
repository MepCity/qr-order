import type { IncomingMessage, ServerResponse } from 'node:http';
import { forbidden } from '../errors.js';
import { ADMIN_PREFIX, matchRoute } from '../http.js';
import type { AdminLimits } from './admin-limits.js';

type Next = (error?: unknown) => void;

export const SAFE_METHODS: ReadonlySet<string> = new Set(['GET', 'HEAD']);
export const PANEL_HEADER = 'x-qr-panel';

/** Whether `url` is under the admin prefix: the only test the boundary below applies. */
export const isAdminPath = (url: string | undefined): boolean =>
  (url ?? '').split('?')[0]?.startsWith(ADMIN_PREFIX) === true;

/**
 * The admin boundary, applied by path prefix to every request under /v1/admin/ before routing,
 * so no admin route can be added without it:
 * - `Cache-Control: no-store` on every response, errors included;
 * - request forgery guard: a state-changing request must come from the panel's own origin
 *   (Origin, compared exactly) and carry `X-QR-Panel: 1`, which a cross-site form cannot send and
 *   a cross-site script cannot without a CORS preflight the API never answers;
 * - per-client rate limit, before the body is parsed (login family: before any key derivation).
 * The guard runs first, so a forged request costs no rate-limit token and no parse.
 */
export function adminBoundary(panelOrigin: string, limits: AdminLimits) {
  return (req: IncomingMessage, res: ServerResponse, next: Next): void => {
    if (!isAdminPath(req.url)) {
      next();
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    if (
      !SAFE_METHODS.has(req.method ?? '') &&
      (req.headers.origin !== panelOrigin || req.headers[PANEL_HEADER] !== '1')
    ) {
      next(forbidden('ORIGIN_REFUSED'));
      return;
    }
    try {
      limits.admit(req, matchRoute(req.method, req.url).admin ?? 'admin');
      next();
    } catch (error) {
      next(error);
    }
  };
}
