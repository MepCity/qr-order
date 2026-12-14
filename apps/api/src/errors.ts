import type {
  PasswordProblem,
  PaymentErrorCode,
  SelectionIssueReason,
  SettingsWriteIssue,
} from '@qr/domain';

export type ErrorCode =
  | PaymentErrorCode
  | 'INVALID_REQUEST'
  | 'INVALID_JSON'
  | 'UNSUPPORTED_MEDIA_TYPE'
  | 'PAYLOAD_TOO_LARGE'
  | 'SESSION_REQUIRED'
  | 'SESSION_INVALID'
  | 'UNKNOWN_POINT'
  | 'ORDER_NOT_FOUND'
  | 'NOT_FOUND'
  | 'POINT_CLOSED'
  | 'TABLE_BUSY'
  | 'ORDERING_CLOSED'
  | 'NOTES_DISABLED'
  | 'SPEND_LIMIT'
  | 'POLICY_CHANGED'
  | 'CURRENCY_CHANGED'
  | 'METHOD_UNAVAILABLE'
  | 'ITEM_UNAVAILABLE'
  | 'PRICE_CHANGED'
  | 'INVALID_SELECTION'
  | 'REQUEST_KEY_REUSED'
  | 'IN_PROGRESS'
  | 'TOTAL_LIMIT'
  | 'RATE_LIMITED'
  | 'LOGIN_FAILED'
  | 'ORIGIN_REFUSED'
  | 'WEAK_PASSWORD'
  | 'PASSWORD_INCORRECT'
  | 'PERMISSION_DENIED'
  | 'TENANT_REQUIRED'
  | 'LAST_OWNER'
  | 'ALREADY_MEMBER'
  | 'ACCOUNT_EXISTS'
  | 'PASSWORD_REQUIRED'
  | 'TOKEN_INVALID'
  | 'SIGN_IN_REQUIRED'
  | 'MAIL_DISABLED'
  | 'INVITATION_LIMIT'
  | 'CONFLICT'
  | 'BRANCH_FIXED'
  | 'BRAND_FIXED'
  | 'AREA_BRANCH_MISMATCH'
  | 'CURRENCY_LOCKED'
  | 'CURRENCY_UNSETTLED'
  | 'OPEN_VISITS'
  | 'PARENT_ARCHIVED'
  | 'ORDER_MISMATCH'
  | 'OPTION_RANGE_INVALID'
  | 'OPTION_LIMIT'
  | 'OPTION_SELF_REFERENCE'
  | 'MENU_BOUND'
  | 'SETTINGS_POLICY_VIOLATION'
  | 'PRECONDITION_REQUIRED'
  | 'VERSION_MISMATCH'
  | 'VERSION_REQUIRED'
  | 'INVALID_TRANSITION'
  | 'REASON_REQUIRED'
  | 'REASON_TOO_LONG'
  | 'INVALID_REFERENCE'
  | 'INVALID_METHOD'
  | 'ROOM_CHARGE'
  | 'AMOUNT_MISMATCH'
  | 'NOTHING_DUE'
  | 'PAYMENT_IN_PROGRESS'
  | 'ALREADY_VOIDED'
  | 'VISIT_BUSY'
  | 'VISIT_CLOSED'
  | 'VISIT_OPEN'
  | 'NAME_TAKEN'
  | 'STATION_LIMIT'
  | 'STATION_ROUTED'
  | 'STATION_BUSY'
  | 'DEFAULT_ROUTE'
  | 'STREAM_LIMIT'
  | 'METHOD_NOT_ALLOWED'
  | 'CALLS_DISABLED'
  | 'TRY_AGAIN'
  | 'REQUEST_FAILED'
  | 'NOT_READY'
  | 'PAYMENTS_UNAVAILABLE'
  | 'INTERNAL';

export type ItemIssueReason = 'PRICE_CHANGED' | 'ITEM_UNAVAILABLE';

export interface ItemIssue {
  /** The first basket line (0-based) the issue was found on. */
  readonly index: number;
  readonly productId: string;
  readonly reason: ItemIssueReason;
  /** Present for PRICE_CHANGED: the server price, with the line's selections, to confirm. */
  readonly currentUnitMinor?: number;
}

/** One problem with the selections of one basket line (INVALID_SELECTION). */
export interface SelectionItemIssue {
  readonly index: number;
  readonly productId: string;
  readonly groupId?: string;
  readonly reason: SelectionIssueReason;
  /** Present for UNKNOWN_CHOICE and CHOICE_UNAVAILABLE: the distinct offending choice ids. */
  readonly choiceIds?: readonly string[];
}

/** Why a point does not take orders right now; see orderingStatus in settings.ts. */
export type ClosedReason =
  | 'SETTINGS_INVALID'
  | 'ORDERING_DISABLED'
  | 'NO_PAYMENT_METHOD'
  | 'TIME_ZONE_INVALID'
  | 'OUTSIDE_SERVICE_HOURS'
  | 'NO_MENU'
  | 'POINT_CLOSED';

export interface FieldIssue {
  readonly field: string;
  readonly reason: string;
}

export type ErrorDetails =
  | { readonly items: readonly ItemIssue[] }
  | { readonly items: readonly SelectionItemIssue[] }
  | { readonly reason: ClosedReason }
  | { readonly reason: PasswordProblem }
  | { readonly fields: readonly FieldIssue[] }
  | { readonly issues: readonly SettingsWriteIssue[] };

export interface ErrorBody {
  readonly statusCode: number;
  readonly message: ErrorCode;
  readonly details?: ErrorDetails;
}

/** An expected failure with a stable code. Anything else is reported as 500 INTERNAL. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: ErrorCode,
    readonly details?: ErrorDetails,
    readonly retryAfterSeconds?: number,
  ) {
    super(code);
    this.name = 'ApiError';
  }
}

export const badRequest = (code: ErrorCode = 'INVALID_REQUEST') => new ApiError(400, code);
export const unauthorized = (code: ErrorCode) => new ApiError(401, code);
export const forbidden = (code: ErrorCode) => new ApiError(403, code);
export const notFound = (code: ErrorCode) => new ApiError(404, code);
export const conflict = (code: ErrorCode, details?: ErrorDetails) =>
  new ApiError(409, code, details);
export const unprocessable = (code: ErrorCode, details?: ErrorDetails) =>
  new ApiError(422, code, details);
