export const PAYMENT_METHODS = Object.freeze([
  'ONLINE',
  'PAY_LATER',
  'ROOM_CHARGE',
  'ON_DELIVERY',
] as const);
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

export function isPaymentMethod(value: unknown): value is PaymentMethod {
  return typeof value === 'string' && (PAYMENT_METHODS as readonly string[]).includes(value);
}

/** The methods a guest may choose at one service point, and the settings version they come from. */
export interface PaymentPolicy {
  /** Presentation order of the most specific level that lists methods. */
  readonly methods: readonly PaymentMethod[];
  /** Changes whenever any settings document or capability that contributed to it changes. */
  readonly version: string;
}

export interface PaymentSnapshot extends PaymentPolicy {
  readonly method: PaymentMethod;
  readonly orderedAt: string;
  readonly requiresPrepayment: boolean;
}

function checkVersion(version: string): void {
  if (typeof version !== 'string' || !version.trim()) {
    throw new RangeError('Geçersiz ayar sürümü.');
  }
}

/** Snapshot a freshly resolved server policy. ROOM_CHARGE still requires PMS confirmation. */
export function snapshotPayment(
  policy: PaymentPolicy,
  method: PaymentMethod,
  at: Date,
): PaymentSnapshot {
  const { version } = policy;
  checkVersion(version);
  const methods = [...new Set(policy.methods.filter(isPaymentMethod))];
  if (!methods.includes(method)) {
    throw new RangeError('Bu siparişte seçilen ödeme yöntemi kullanılamıyor.');
  }
  if (!(at instanceof Date) || !Number.isFinite(at.getTime())) {
    throw new RangeError('Geçersiz sipariş zamanı.');
  }
  return Object.freeze({
    version,
    methods: Object.freeze(methods),
    method,
    orderedAt: at.toISOString(),
    requiresPrepayment: method === 'ONLINE',
  });
}

/**
 * Every state of a round (docs/operasyon.md). A round starts in one of the first three
 * (initialRoundState); the transitions are ROUND_TRANSITIONS in operations.ts, mirrored by the
 * database (round_transition_allowed, 0009_operations.sql).
 */
export const ROUND_STATES = Object.freeze([
  'AWAITING_PAYMENT',
  'AWAITING_ROOM_APPROVAL',
  'AWAITING_STAFF',
  'ACCEPTED',
  'COMPLETED',
  'REJECTED',
  'CANCELLED',
  'WITHDRAWN',
] as const);
export type RoundState = (typeof ROUND_STATES)[number];

/** The states a round can start in. */
export const INITIAL_ROUND_STATES = Object.freeze([
  'AWAITING_PAYMENT',
  'AWAITING_ROOM_APPROVAL',
  'AWAITING_STAFF',
] as const satisfies readonly RoundState[]);
export type InitialRoundState = (typeof INITIAL_ROUND_STATES)[number];

/**
 * The state a new round starts in. Prepayment waits for the payment, a room charge for the stay's
 * approval, everything else for staff. The single source of truth: the database trigger
 * round_initial_state (rounds_state_follows_method) mirrors it and a schema test compares the two.
 */
export function initialRoundState(method: PaymentMethod): InitialRoundState {
  switch (method) {
    case 'ONLINE':
      return 'AWAITING_PAYMENT';
    case 'ROOM_CHARGE':
      return 'AWAITING_ROOM_APPROVAL';
    case 'PAY_LATER':
    case 'ON_DELIVERY':
      return 'AWAITING_STAFF';
  }
}
