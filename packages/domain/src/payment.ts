export const PAYMENT_METHODS = Object.freeze([
  'ONLINE',
  'PAY_LATER',
  'ROOM_CHARGE',
  'ON_DELIVERY',
] as const);
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];
export type Channel = 'CAFE' | 'ROOM';
export type PolicyVersion = number | string;

export interface PaymentPolicyInput {
  readonly channel: Channel;
  /** The venue's policy for this channel, in presentation order. */
  readonly allowed: readonly PaymentMethod[];
  /** Methods the venue can actually process at order time. */
  readonly capabilities: readonly PaymentMethod[];
  /** An area or table may narrow the choices. An empty list disables ordering. */
  readonly overrides?: readonly PaymentMethod[];
  readonly version: PolicyVersion;
}

export interface PaymentPolicy {
  readonly channel: Channel;
  readonly methods: readonly PaymentMethod[];
  readonly version: PolicyVersion;
}

export interface PaymentSnapshot extends PaymentPolicy {
  readonly method: PaymentMethod;
  readonly orderedAt: string;
  readonly requiresPrepayment: boolean;
}

function checkIdentity(channel: Channel, version: PolicyVersion): void {
  if (channel !== 'CAFE' && channel !== 'ROOM') {
    throw new RangeError('Geçersiz sipariş kanalı.');
  }
  if (
    typeof version === 'string' ? !version.trim() : !Number.isSafeInteger(version) || version < 0
  ) {
    throw new RangeError('Geçersiz ödeme kuralı sürümü.');
  }
}

function knownMethods(values: readonly PaymentMethod[]): PaymentMethod[] {
  // Checked through an `unknown` alias so `values` keeps its type (isArray narrows readonly arrays to any[]).
  const runtimeValue: unknown = values;
  if (!Array.isArray(runtimeValue)) return [];
  return [...new Set(values.filter((method) => PAYMENT_METHODS.includes(method)))];
}

/** No implicit fallback, even when a payment provider goes offline. */
export function resolvePaymentPolicy(input: PaymentPolicyInput): PaymentPolicy {
  const { channel, version, allowed, capabilities, overrides } = input;
  checkIdentity(channel, version);
  const active = knownMethods(capabilities);
  const local = overrides === undefined ? undefined : knownMethods(overrides);
  const methods = knownMethods(allowed).filter(
    (method) => active.includes(method) && (local === undefined || local.includes(method)),
  );
  return Object.freeze({ channel, version, methods: Object.freeze(methods) });
}

/** Snapshot a freshly resolved server policy. ROOM_CHARGE still requires PMS confirmation. */
export function snapshotPayment(
  policy: PaymentPolicy,
  method: PaymentMethod,
  at: Date,
): PaymentSnapshot {
  const { channel, version } = policy;
  checkIdentity(channel, version);
  const methods = knownMethods(policy.methods);
  if (!methods.includes(method)) {
    throw new RangeError('Bu siparişte seçilen ödeme yöntemi kullanılamıyor.');
  }
  if (!(at instanceof Date) || !Number.isFinite(at.getTime())) {
    throw new RangeError('Geçersiz sipariş zamanı.');
  }
  return Object.freeze({
    channel,
    version,
    methods: Object.freeze(methods),
    method,
    orderedAt: at.toISOString(),
    requiresPrepayment: method === 'ONLINE',
  });
}
