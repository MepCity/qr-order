import type { MessageKey, Params } from '../i18n/messages';
import { CODE_TO_KEY, DOCUMENTED_ERROR_CODES, type DocumentedErrorCode } from './error-codes';
import { fieldReasonSpec } from './field-errors';

export { DOCUMENTED_ERROR_CODES, type DocumentedErrorCode };

export interface FieldIssue {
  readonly field: string;
  readonly reason: string;
}

export interface PolicyIssue {
  readonly code: string;
  readonly methods?: readonly string[];
  readonly parentLimitMinor?: number;
  readonly issues?: readonly string[];
}

export interface ErrorDetails {
  readonly fields?: readonly FieldIssue[];
  readonly reason?: string;
  readonly issues?: readonly PolicyIssue[];
}

export class AdminApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly details?: ErrorDetails,
    readonly retryAfterSeconds?: number,
  ) {
    super(code);
    this.name = 'AdminApiError';
  }
}

const PASSWORD_REASON_KEY: Readonly<Record<string, MessageKey>> = {
  TOO_SHORT: 'error.password.TOO_SHORT',
  TOO_LONG: 'error.password.TOO_LONG',
  TOO_COMMON: 'error.password.TOO_COMMON',
  CONTAINS_EMAIL: 'error.password.CONTAINS_EMAIL',
};

const POLICY_ISSUE_KEY: Readonly<Record<string, MessageKey>> = {
  REOPENS_PARENT: 'error.policy.REOPENS_PARENT',
  RAISES_PARENT_LIMIT: 'error.policy.RAISES_PARENT_LIMIT',
  WIDENS_PARENT: 'error.policy.WIDENS_PARENT',
  UNSUPPORTED_METHOD: 'error.policy.UNSUPPORTED_METHOD',
};

/** Maps any API error or network exception to a catalog key and interpolation params. */
export function errorMessageSpec(error: unknown): {
  readonly key: MessageKey;
  readonly params?: Params;
} {
  if (!(error instanceof AdminApiError)) {
    return { key: 'error.NETWORK' };
  }
  if (error.code === 'RATE_LIMITED') {
    if (error.retryAfterSeconds !== undefined && error.retryAfterSeconds > 0) {
      return {
        key: 'error.RATE_LIMITED_RETRY',
        params: { seconds: error.retryAfterSeconds },
      };
    }
    return { key: 'error.RATE_LIMITED' };
  }
  if (error.code === 'WEAK_PASSWORD' && error.details?.reason) {
    const specific = PASSWORD_REASON_KEY[error.details.reason];
    if (specific) return { key: specific };
  }
  if (error.code === 'SETTINGS_POLICY_VIOLATION' && error.details?.issues?.length) {
    const first = error.details.issues[0];
    const specific = first ? POLICY_ISSUE_KEY[first.code] : undefined;
    if (specific) return { key: specific };
  }
  const mapped = CODE_TO_KEY[error.code];
  if (mapped) return { key: mapped };
  if (error.status === 401) return { key: 'error.SESSION_INVALID' };
  if (error.status === 403) return { key: 'error.PERMISSION_DENIED' };
  if (error.status === 404) return { key: 'error.NOT_FOUND' };
  if (error.status === 409) return { key: 'error.CONFLICT' };
  if (error.status === 412) return { key: 'error.VERSION_MISMATCH' };
  if (error.status === 429) return { key: 'error.RATE_LIMITED' };
  return { key: 'error.INTERNAL' };
}

/**
 * Extracts API `details.fields` into a field-name -> translated message map for form display.
 * Raw API reasons are never returned; see `fieldReasonSpec` for the mapping.
 */
export function fieldErrorsOf(
  error: unknown,
  t: (key: MessageKey, params?: Params) => string,
): Record<string, string> {
  if (!(error instanceof AdminApiError) || !error.details?.fields) return {};
  const map: Record<string, string> = {};
  for (const issue of error.details.fields) {
    if (Object.hasOwn(map, issue.field)) continue;
    const spec = fieldReasonSpec(typeof issue.reason === 'string' ? issue.reason : '');
    map[issue.field] = t(spec.key, spec.params);
  }
  return map;
}

/** Parses an HTTP error response from /api/admin/* into an AdminApiError. */
export function parseApiErrorBody(
  status: number,
  rawBody: unknown,
  retryAfterHeader: string | null,
): AdminApiError {
  const retry =
    retryAfterHeader !== null && /^\d+$/.test(retryAfterHeader.trim())
      ? Number.parseInt(retryAfterHeader.trim(), 10)
      : undefined;
  if (typeof rawBody === 'object' && rawBody !== null) {
    const obj = rawBody as { message?: unknown; details?: unknown };
    const code = typeof obj.message === 'string' ? obj.message : 'INTERNAL';
    const details =
      typeof obj.details === 'object' && obj.details !== null
        ? (obj.details as ErrorDetails)
        : undefined;
    return new AdminApiError(status, code, details, retry);
  }
  return new AdminApiError(
    status,
    status >= 500 ? 'INTERNAL' : 'INVALID_REQUEST',
    undefined,
    retry,
  );
}
