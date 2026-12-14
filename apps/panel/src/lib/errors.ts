import type { MessageKey, Params } from '../i18n/messages';
import { fieldReasonSpec } from './field-errors';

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

export const DOCUMENTED_ERROR_CODES = [
  'INVALID_REQUEST',
  'INVALID_JSON',
  'SESSION_REQUIRED',
  'SESSION_INVALID',
  'LOGIN_FAILED',
  'ORIGIN_REFUSED',
  'PASSWORD_INCORRECT',
  'TENANT_REQUIRED',
  'PERMISSION_DENIED',
  'LAST_OWNER',
  'CONFLICT',
  'BRAND_FIXED',
  'BRANCH_FIXED',
  'AREA_BRANCH_MISMATCH',
  'CURRENCY_LOCKED',
  'OPEN_VISITS',
  'PARENT_ARCHIVED',
  'ORDER_MISMATCH',
  'OPTION_RANGE_INVALID',
  'OPTION_LIMIT',
  'OPTION_SELF_REFERENCE',
  'MENU_BOUND',
  'TRY_AGAIN',
  'ALREADY_MEMBER',
  'SIGN_IN_REQUIRED',
  'INVITATION_LIMIT',
  'TOKEN_INVALID',
  'MAIL_DISABLED',
  'VERSION_MISMATCH',
  'PRECONDITION_REQUIRED',
  'NOT_FOUND',
  'REQUEST_KEY_REUSED',
  'IN_PROGRESS',
  'PAYLOAD_TOO_LARGE',
  'UNSUPPORTED_MEDIA_TYPE',
  'WEAK_PASSWORD',
  'SETTINGS_POLICY_VIOLATION',
  'RATE_LIMITED',
  'INTERNAL',
] as const;

export type DocumentedErrorCode = (typeof DOCUMENTED_ERROR_CODES)[number];

const CODE_TO_KEY: Readonly<Record<string, MessageKey>> = {
  INVALID_REQUEST: 'error.INVALID_REQUEST',
  INVALID_JSON: 'error.INVALID_REQUEST',
  SESSION_REQUIRED: 'error.SESSION_INVALID',
  SESSION_INVALID: 'error.SESSION_INVALID',
  LOGIN_FAILED: 'error.LOGIN_FAILED',
  ORIGIN_REFUSED: 'error.ORIGIN_REFUSED',
  PASSWORD_INCORRECT: 'error.PASSWORD_INCORRECT',
  TENANT_REQUIRED: 'error.TENANT_REQUIRED',
  PERMISSION_DENIED: 'error.PERMISSION_DENIED',
  LAST_OWNER: 'error.LAST_OWNER',
  CONFLICT: 'error.CONFLICT',
  BRAND_FIXED: 'error.BRAND_FIXED',
  BRANCH_FIXED: 'error.BRANCH_FIXED',
  AREA_BRANCH_MISMATCH: 'error.AREA_BRANCH_MISMATCH',
  CURRENCY_LOCKED: 'error.CURRENCY_LOCKED',
  OPEN_VISITS: 'error.OPEN_VISITS',
  PARENT_ARCHIVED: 'error.PARENT_ARCHIVED',
  ORDER_MISMATCH: 'error.ORDER_MISMATCH',
  OPTION_RANGE_INVALID: 'error.OPTION_RANGE_INVALID',
  OPTION_LIMIT: 'error.OPTION_LIMIT',
  OPTION_SELF_REFERENCE: 'error.OPTION_SELF_REFERENCE',
  MENU_BOUND: 'error.MENU_BOUND',
  TRY_AGAIN: 'error.TRY_AGAIN',
  ALREADY_MEMBER: 'error.ALREADY_MEMBER',
  SIGN_IN_REQUIRED: 'error.SIGN_IN_REQUIRED',
  INVITATION_LIMIT: 'error.INVITATION_LIMIT',
  TOKEN_INVALID: 'error.TOKEN_INVALID',
  MAIL_DISABLED: 'error.MAIL_DISABLED',
  VERSION_MISMATCH: 'error.VERSION_MISMATCH',
  PRECONDITION_REQUIRED: 'error.PRECONDITION_REQUIRED',
  NOT_FOUND: 'error.NOT_FOUND',
  REQUEST_KEY_REUSED: 'error.REQUEST_KEY_REUSED',
  IN_PROGRESS: 'error.IN_PROGRESS',
  PAYLOAD_TOO_LARGE: 'error.PAYLOAD_TOO_LARGE',
  UNSUPPORTED_MEDIA_TYPE: 'error.INVALID_REQUEST',
  WEAK_PASSWORD: 'error.WEAK_PASSWORD',
  SETTINGS_POLICY_VIOLATION: 'error.SETTINGS_POLICY_VIOLATION',
  RATE_LIMITED: 'error.RATE_LIMITED',
  INTERNAL: 'error.INTERNAL',
};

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
