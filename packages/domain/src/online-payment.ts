/**
 * Online payments, refunds and reconciliation (stage G, docs/tahsilat.md). The database enforces
 * the same states and transitions (0011_payments.sql: ledger.payment_transition_allowed,
 * ledger.refund_transition_allowed and the CHECK lists); database tests compare every pair.
 */

/**
 * CREATED: written with its holds, the provider session not yet open. PENDING: the guest is at
 * the provider. CAPTURED: the money is ours. FAILED, EXPIRED, CANCELLED: ended unpaid (the
 * provider refused, the time ran out with a definite "not paid", the guest gave up).
 */
export const PAYMENT_STATES = Object.freeze([
  'CREATED',
  'PENDING',
  'CAPTURED',
  'FAILED',
  'EXPIRED',
  'CANCELLED',
] as const);
export type PaymentState = (typeof PAYMENT_STATES)[number];

/**
 * From CREATED the payments service may record a definite outcome before a session opened; a
 * payment that ended unpaid may still be captured late (the provider is the truth).
 */
export const PAYMENT_TRANSITIONS: Readonly<Record<PaymentState, readonly PaymentState[]>> =
  Object.freeze({
    CREATED: ['PENDING', 'CAPTURED', 'FAILED', 'EXPIRED', 'CANCELLED'],
    PENDING: ['CAPTURED', 'FAILED', 'EXPIRED', 'CANCELLED'],
    CAPTURED: [],
    FAILED: ['CAPTURED'],
    EXPIRED: ['CAPTURED'],
    CANCELLED: ['CAPTURED'],
  });

/** States in which a payment is under way: it holds money of its rounds. */
export const PAYMENT_OPEN_STATES = Object.freeze(['CREATED', 'PENDING'] as const);

/** What a payment pays: the session's rounds, the whole table, or one round (its prepayment). */
export const PAYMENT_SCOPES = Object.freeze(['OWN', 'TABLE', 'ROUND'] as const);
export type PaymentScope = (typeof PAYMENT_SCOPES)[number];

export const PAYMENT_PROVIDERS = Object.freeze(['SIMULATOR', 'IYZICO', 'PAYTR'] as const);
export type PaymentProvider = (typeof PAYMENT_PROVIDERS)[number];

export const PAYMENT_ACCOUNT_MODES = Object.freeze(['TEST', 'LIVE'] as const);
export type PaymentAccountMode = (typeof PAYMENT_ACCOUNT_MODES)[number];

/**
 * REQUESTED: written, not sent. SENDING: marked before the provider is called. UNKNOWN: the send
 * may have reached the provider; asked about, never sent again. SUCCEEDED and FAILED are final.
 * A manual refund (at the till) is born SUCCEEDED. SENDING goes back to REQUESTED only when the
 * service knows nothing left its process (ledger.release_refund: breaker open, refused host, no
 * usable account binding, a lease too short for the call).
 */
export const REFUND_STATES = Object.freeze([
  'REQUESTED',
  'SENDING',
  'SUCCEEDED',
  'FAILED',
  'UNKNOWN',
] as const);
export type RefundState = (typeof REFUND_STATES)[number];

export const REFUND_TRANSITIONS: Readonly<Record<RefundState, readonly RefundState[]>> =
  Object.freeze({
    REQUESTED: ['SENDING', 'FAILED'],
    SENDING: ['REQUESTED', 'SUCCEEDED', 'FAILED', 'UNKNOWN'],
    SUCCEEDED: [],
    FAILED: [],
    UNKNOWN: ['SUCCEEDED', 'FAILED'],
  });

/** Refunds that count as sent in every debt (docs/tahsilat.md "Borç tanımları"). */
export const REFUND_OPEN_STATES = Object.freeze(['REQUESTED', 'SENDING', 'UNKNOWN'] as const);

export const REFUND_SOURCES = Object.freeze(['PROVIDER', 'MANUAL'] as const);
export type RefundSource = (typeof REFUND_SOURCES)[number];

/** STAFF: a person asked for it, with a reason. UNALLOCATED: the distribution's remainder. */
export const REFUND_REASON_CODES = Object.freeze(['STAFF', 'UNALLOCATED'] as const);
export type RefundReasonCode = (typeof REFUND_REASON_CODES)[number];

/** Where a round's collection came from: recorded at the till, or a provider capture's share. */
export const SETTLEMENT_SOURCES = Object.freeze(['MANUAL', 'PROVIDER'] as const);
export type SettlementSource = (typeof SETTLEMENT_SOURCES)[number];

export const PAYMENT_EVENT_STATES = Object.freeze(['RECEIVED', 'PROCESSED', 'INVALID'] as const);
export type PaymentEventState = (typeof PAYMENT_EVENT_STATES)[number];

/**
 * MISSING_PROVIDER, MISSING_LOCAL, AMOUNT_MISMATCH, STATE_MISMATCH: reconciliation, and the
 * outcomes the payments service records (a verified capture of another amount, a failure reported
 * for a captured payment). CURRENCY_MISMATCH: a capture in another currency (decision 55).
 * INVALID_EVENTS: notifications that failed verification. REFERENCE_CONFLICT: an outcome naming a
 * provider reference that is another payment's, or not this payment's, and a provider answer
 * naming another order or reference than the one asked about. REFUND_STUCK: an automatic refund
 * failed its last attempt (PAYMENT_LIMITS.refundRetry). ACCOUNT_UNUSABLE: the payments service
 * cannot bind the account (no adapter in its build, or a credential it cannot open or use;
 * decision 59). REFUND_UNRESOLVED: an UNKNOWN refund the service cannot settle by asking (no refund
 * lookup, or the lookup fails); staff resolve it (decision 60). HOOK_BACKLOG: the account's
 * unprocessed notifications reached their cap; the endpoint answers 429 until they drain.
 * DUPLICATE_PROVIDER_REF: multiple distinct successful provider references matched one local
 * payment or refund. PROVIDER_PENDING_STALE: a provider record stayed PENDING past the bounded
 * reconciliation deferral window (24 h after the UTC day ended). RECONCILIATION_GAP: claim_
 * reconciliation moved past unreconciled days beyond the catch-up window. PROVIDER_DATA_MISSING:
 * a provider's successful record lacked amountMinor or currency during reconciliation.
 * PROVIDER_RECHECK_UNRESOLVED: a payment ended unpaid at a provider whose sessions outlive their
 * end was asked about once more, and no definite answer came for 24 hours (0014).
 */
export const FINDING_KINDS = Object.freeze([
  'MISSING_PROVIDER',
  'MISSING_LOCAL',
  'AMOUNT_MISMATCH',
  'CURRENCY_MISMATCH',
  'STATE_MISMATCH',
  'INVALID_EVENTS',
  'REFERENCE_CONFLICT',
  'REFUND_STUCK',
  'ACCOUNT_UNUSABLE',
  'REFUND_UNRESOLVED',
  'HOOK_BACKLOG',
  'DUPLICATE_PROVIDER_REF',
  'PROVIDER_PENDING_STALE',
  'RECONCILIATION_GAP',
  'PROVIDER_DATA_MISSING',
  'PROVIDER_RECHECK_UNRESOLVED',
] as const);
export type FindingKind = (typeof FINDING_KINDS)[number];

/** Keys a reconciliation finding's details may carry (ledger.record_finding). */
export const FINDING_DETAIL_KEYS = Object.freeze([
  'ourAmountMinor',
  'theirAmountMinor',
  'ourState',
  'theirState',
  'currency',
  'theirCurrency',
  'at',
  'count',
  'reason',
] as const);

/** Fixed limits the database enforces (0012_payments_api.sql). */
export const PAYMENT_LIMITS = Object.freeze({
  /** Payments under way per visit. */
  openPerVisit: 5,
  /** Payments started per visit within `windowMinutes`. */
  startsPerWindow: 10,
  windowMinutes: 10,
  /**
   * How long past its expiry a payment under way still counts (decision 56): its holds, the
   * PAYMENT_IN_PROGRESS refusals and the visit's busy rule end at expiresAt plus this. A round
   * waiting for payment with no payment inside that bound (or none started within the timeout
   * plus this of its creation) is rejected by the payments service (PAYMENT_TIMEOUT).
   */
  busyGraceMinutes: 5,
  /** An UNKNOWN refund the provider does not know this long after it was sent is FAILED. */
  unknownRefundHours: 24,
  /**
   * An automatic (UNALLOCATED) refund that failed is requested again, at most `attempts` times in
   * all, the next attempt after these delays; then a REFUND_STUCK finding.
   */
  refundRetry: { attempts: 5, delayMinutes: [5, 20, 80, 320] },
  /** Sealed raw notification bodies are removed after this many days. */
  eventBodyDays: 30,
  /** Credentials of disabled accounts are removed after this many days (the refund period). */
  credentialDays: 400,
  /** Staff list pages. */
  pageSize: { min: 1, max: 100, default: 50 },
  /** Claims of the payments service. */
  claimBatch: { min: 1, max: 100 },
  leaseSeconds: { min: 5, max: 600, default: 60 },
  /** A reconciliation window of the service, at most. */
  reconcileWindowDays: 3,
  /**
   * Back-off of an item the service could not finish (ledger.defer_claim, ledger.release_refund):
   * the n-th deferral waits min(maxSeconds, baseSeconds · 2^n) before it is claimed again.
   */
  deferral: { baseSeconds: 10, maxSeconds: 600 },
  /** Unprocessed (RECEIVED) notifications an account may have; beyond, the endpoint answers 429. */
  receivedEventsPerAccount: 1000,
  /** Days back a reconciliation catches up at most (ledger.claim_reconciliation). */
  reconcileCatchUpDays: 7,
  /** A guest's request to ask the provider now (ledger.guest_check_payment), at most this often. */
  checkEverySeconds: 30,
} as const);

export type PaymentErrorCode =
  | 'INVALID_REQUEST'
  | 'REQUEST_KEY_REUSED'
  | 'ONLINE_DISABLED'
  | 'PAYMENT_LIMIT'
  | 'NOTHING_DUE'
  | 'AMOUNT_OUT_OF_RANGE'
  | 'AMOUNT_CHANGED'
  | 'INVALID_TRANSITION'
  | 'VERSION_MISMATCH'
  | 'REFUND_IN_PROGRESS'
  | 'NOT_CAPTURED'
  | 'NO_REFUND_DUE'
  | 'INVALID_METHOD'
  | 'LIVE_DISABLED'
  | 'TRY_AGAIN'
  | 'PAYMENT_IN_PROGRESS'
  | 'VISIT_CLOSED'
  | 'ACCOUNT_UNAVAILABLE'
  | 'SIMULATOR_DISABLED'
  | 'PROVIDER_DISABLED'
  | 'BUYER_DATA_REQUIRED';

export interface PaymentError {
  readonly status: 400 | 409 | 412 | 422 | 429;
  readonly code: PaymentErrorCode;
}

/**
 * The named database errors of the payment functions (the constraint name PostgreSQL reports)
 * and what the API answers for each (docs/tahsilat.md "G1 sözleşmesi"). A schema test checks
 * that every name is raised or declared by a migration.
 */
export const PAYMENT_ERRORS: Readonly<Record<string, PaymentError>> = Object.freeze({
  payments_scope: { status: 400, code: 'INVALID_REQUEST' },
  payments_request_key_required: { status: 400, code: 'INVALID_REQUEST' },
  payments_buyer_data: { status: 400, code: 'INVALID_REQUEST' },
  payments_buyer_required: { status: 422, code: 'BUYER_DATA_REQUIRED' },
  payments_page: { status: 400, code: 'INVALID_REQUEST' },
  payments_request_key_reused: { status: 409, code: 'REQUEST_KEY_REUSED' },
  payments_online_disabled: { status: 409, code: 'ONLINE_DISABLED' },
  payments_limit: { status: 429, code: 'PAYMENT_LIMIT' },
  payments_nothing_due: { status: 409, code: 'NOTHING_DUE' },
  payments_amount_range: { status: 422, code: 'AMOUNT_OUT_OF_RANGE' },
  // The guest was shown the scope's whole amount and it changed since (guest_start_payment exact).
  payments_amount_changed: { status: 409, code: 'AMOUNT_CHANGED' },
  payments_transition: { status: 409, code: 'INVALID_TRANSITION' },
  payments_version: { status: 412, code: 'VERSION_MISMATCH' },
  refunds_amount: { status: 422, code: 'AMOUNT_OUT_OF_RANGE' },
  refunds_one_open: { status: 409, code: 'REFUND_IN_PROGRESS' },
  refunds_not_captured: { status: 409, code: 'NOT_CAPTURED' },
  refunds_nothing_owed: { status: 409, code: 'NO_REFUND_DUE' },
  refunds_method: { status: 422, code: 'INVALID_METHOD' },
  refunds_account_unavailable: { status: 409, code: 'ACCOUNT_UNAVAILABLE' },
  payment_accounts_live_disabled: { status: 409, code: 'LIVE_DISABLED' },
  payment_accounts_simulator_disabled: { status: 409, code: 'SIMULATOR_DISABLED' },
  payment_accounts_provider_disabled: { status: 409, code: 'PROVIDER_DISABLED' },
  payment_accounts_credential_version: { status: 400, code: 'INVALID_REQUEST' },
  payment_accounts_buyer_fields: { status: 400, code: 'INVALID_REQUEST' },
  payment_accounts_provider: { status: 400, code: 'INVALID_REQUEST' },
  payment_accounts_mode: { status: 400, code: 'INVALID_REQUEST' },
  payment_accounts_fingerprint: { status: 400, code: 'INVALID_REQUEST' },
  payment_accounts_credential: { status: 400, code: 'INVALID_REQUEST' },
  payment_accounts_key_version: { status: 400, code: 'INVALID_REQUEST' },
  payment_accounts_simulator_test: { status: 400, code: 'INVALID_REQUEST' },
  payment_accounts_one_active: { status: 409, code: 'TRY_AGAIN' },
  // Two service calls naming the same provider reference at once; the retry gets the named
  // result REFERENCE_CONFLICT and a finding (mark_session_opened, record_outcome).
  payments_provider_ref: { status: 409, code: 'TRY_AGAIN' },
  payment_accounts_version: { status: 412, code: 'VERSION_MISMATCH' },
  refunds_version: { status: 412, code: 'VERSION_MISMATCH' },
  refunds_not_unknown: { status: 409, code: 'INVALID_TRANSITION' },
  round_settlements_nothing_due: { status: 409, code: 'NOTHING_DUE' },
  round_settlements_payment_in_progress: { status: 409, code: 'PAYMENT_IN_PROGRESS' },
  rounds_payment_in_progress: { status: 409, code: 'PAYMENT_IN_PROGRESS' },
  visits_closed: { status: 409, code: 'VISIT_CLOSED' },
});

/**
 * The platform switches (decisions 58, 59), off by default, set only by qr_platform
 * (ledger.set_platform_switch): LIVE accounts, the simulator, and each real provider (IYZICO,
 * PAYTR; G4 turns them on with their adapters). Checked when an account is written, when a guest
 * starts a payment and when the payments service claims work.
 */
export const PAYMENT_PLATFORM_SWITCHES = Object.freeze([
  'payments.liveEnabled',
  'payments.simulatorEnabled',
  'payments.iyzicoEnabled',
  'payments.paytrEnabled',
] as const);
export type PaymentPlatformSwitch = (typeof PAYMENT_PLATFORM_SWITCHES)[number];

export function isPaymentState(value: unknown): value is PaymentState {
  return typeof value === 'string' && (PAYMENT_STATES as readonly string[]).includes(value);
}

export function isRefundState(value: unknown): value is RefundState {
  return typeof value === 'string' && (REFUND_STATES as readonly string[]).includes(value);
}

export function paymentTransitionAllowed(from: PaymentState, to: PaymentState): boolean {
  return PAYMENT_TRANSITIONS[from].includes(to);
}

export function refundTransitionAllowed(from: RefundState, to: RefundState): boolean {
  return REFUND_TRANSITIONS[from].includes(to);
}
