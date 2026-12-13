import type { MenuData, Method, Product } from '../types';

export type CartItem = {
  productId: string;
  expectedUnitMinor: number;
  quantity: number;
  note: string;
};

export type Basket = {
  items: CartItem[];
  note: string;
  payment: Method;
  policyVersion: MenuData['policy']['version'];
};

export interface Receipt {
  id: string;
  state: 'AWAITING_STAFF' | 'AWAITING_PAYMENT' | 'AWAITING_ROOM_APPROVAL';
  method: Method;
  currency: string;
  totalMinor: number;
  note: string;
  createdAt: string;
  items: (Pick<CartItem, 'productId' | 'note' | 'quantity'> & {
    name: string;
    unitMinor: number;
  })[];
}

export type Attempt = { key: string; body: Basket };
export type Cart = {
  items: CartItem[];
  note: string;
  method?: Method;
  token?: string;
  /** Epoch milliseconds reported by the API for `token`, when known. */
  tokenExpiresAt?: number;
  pending?: Attempt;
  receipt?: Receipt;
};

export const emptyCart = (): Cart => ({ items: [], note: '' });

// Client-only identity for basket rows, kept out of the stored and submitted payload.
const lineIds = new WeakMap<CartItem, string>();
let lineCounter = 0;
export function lineKey(item: CartItem): string {
  let id = lineIds.get(item);
  if (!id) {
    id = 'line-' + ++lineCounter;
    lineIds.set(item, id);
  }
  return id;
}
/** Gives an edited copy of a row the same identity as the row it replaces. */
export function sameLine(previous: CartItem, next: CartItem): CartItem {
  lineIds.set(next, lineKey(previous));
  return next;
}

export function makeItem(product: Product, quantity: number, note: string): CartItem {
  return {
    productId: product.id,
    expectedUnitMinor: product.priceMinor,
    quantity,
    note: note.normalize().trim(),
  };
}

export function chosenMethod(cart: Cart, methods: readonly Method[]): Method | undefined {
  if (cart.pending) return cart.pending.body.payment;
  if (cart.method && methods.includes(cart.method)) return cart.method;
  return methods.length === 1 ? methods[0] : undefined;
}

export function addProduct(cart: Cart, product: Product, quantity = 1, note = ''): Cart {
  if (
    cart.pending ||
    !product.available ||
    cart.items.length >= 40 ||
    !Number.isInteger(quantity) ||
    quantity < 1 ||
    quantity > 20
  )
    return cart;
  return { ...cart, items: [...cart.items, makeItem(product, quantity, note)] };
}

/** Only reverse the exact addition still at the end of this draft. */
export function undoAddition(cart: Cart, added: CartItem): Cart {
  if (cart.pending || cart.items.at(-1) !== added) return cart;
  return { ...cart, items: cart.items.slice(0, -1) };
}

export function totals(items: CartItem[]) {
  return items.reduce(
    (sum, item) => ({
      count: sum.count + item.quantity,
      totalMinor: sum.totalMinor + item.quantity * item.expectedUnitMinor,
    }),
    { count: 0, totalMinor: 0 },
  );
}

export function attemptFor(
  cart: Cart,
  payment: Method,
  policyVersion: Basket['policyVersion'],
): Attempt {
  if (cart.pending) return cart.pending;
  // getRandomValues is also available on local, non-TLS preview hosts.
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  // Indexes 6 and 8 always exist in 16 bytes; `?? 0` only satisfies noUncheckedIndexedAccess.
  bytes[6] = ((bytes[6] ?? 0) & 15) | 64;
  bytes[8] = ((bytes[8] ?? 0) & 63) | 128;
  const hex = Array.from(bytes, (n) => n.toString(16).padStart(2, '0')).join('');
  const key = [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join('-');
  return { key, body: { items: cart.items, note: cart.note, payment, policyVersion } };
}

export const METHODS: readonly Method[] = ['ONLINE', 'PAY_LATER', 'ROOM_CHARGE', 'ON_DELIVERY'];

function isCartItem(item: unknown): item is CartItem {
  if (!item || typeof item !== 'object') return false;
  const { productId, expectedUnitMinor, quantity, note } = item as Record<string, unknown>;
  return (
    typeof productId === 'string' &&
    typeof expectedUnitMinor === 'number' &&
    Number.isSafeInteger(expectedUnitMinor) &&
    expectedUnitMinor >= 1 &&
    typeof quantity === 'number' &&
    Number.isInteger(quantity) &&
    quantity >= 1 &&
    quantity <= 20 &&
    typeof note === 'string'
  );
}

export function validItems(items: unknown): items is CartItem[] {
  return Array.isArray(items) && items.length <= 40 && items.every(isCartItem);
}

const REQUEST_KEY = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function validAttempt(value: unknown): value is Attempt {
  if (!value || typeof value !== 'object') return false;
  const { key, body } = value as Partial<Attempt>;
  return (
    typeof key === 'string' &&
    REQUEST_KEY.test(key) &&
    !!body &&
    typeof body === 'object' &&
    validItems(body.items) &&
    body.items.length > 0 &&
    typeof body.note === 'string' &&
    [...body.note].length <= 300 &&
    METHODS.includes(body.payment) &&
    typeof body.policyVersion === 'string' &&
    /^[a-f0-9]{32}$/.test(body.policyVersion)
  );
}

/** `point` is the storage slot of the point (storageSlot.ts); null means no usable storage. */
const slot = (point: string) => 'qr:cart:v3:' + point;

export function saveCart(point: string | null, cart: Cart): boolean {
  if (point === null) return false;
  try {
    sessionStorage.setItem(slot(point), JSON.stringify(cart));
    return true;
  } catch {
    return false;
  }
}

export function readCart(point: string | null): Cart {
  if (point === null) return emptyCart();
  try {
    const raw = sessionStorage.getItem(slot(point));
    if (!raw) return emptyCart();
    // Untrusted storage content: every field is validated below before it is used.
    const c = JSON.parse(raw) as Cart;
    if (
      !c ||
      typeof c.note !== 'string' ||
      !validItems(c.items) ||
      (c.tokenExpiresAt !== undefined && !Number.isSafeInteger(c.tokenExpiresAt)) ||
      (c.pending && (!c.token || !validAttempt(c.pending))) ||
      (c.receipt &&
        (!Array.isArray(c.receipt.items) ||
          typeof c.receipt.id !== 'string' ||
          !METHODS.includes(c.receipt.method)))
    )
      return emptyCart();
    return c;
  } catch {
    return emptyCart();
  }
}

/** Error body: `{ statusCode, message, details? }`, with the error code in `message`. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

async function post(code: string, token?: string, attempt?: Attempt) {
  const path = '/api/v1/q/' + encodeURIComponent(code) + (attempt ? '/orders' : '/sessions');
  const response = await fetch(path, {
    method: 'POST',
    cache: 'no-store',
    signal: AbortSignal.timeout(15000),
    ...(attempt
      ? {
          headers: {
            Authorization: 'Bearer ' + token,
            'Content-Type': 'application/json',
            'Idempotency-Key': attempt.key,
          },
          body: JSON.stringify(attempt.body),
        }
      : {}),
  });
  let result: unknown;
  try {
    result = await response.json();
  } catch {
    // A gateway error page is not JSON. The status still decides how to recover.
    result = undefined;
  }
  if (!response.ok) {
    const body = (result ?? {}) as { message?: unknown; details?: unknown };
    const message = typeof body.message === 'string' ? body.message : 'HTTP_' + response.status;
    throw new ApiError(response.status, message, body.details);
  }
  if (result === undefined) throw new Error('BAD_RESPONSE');
  return result as Record<string, unknown>;
}

export async function openGuest(code: string): Promise<{ token: string; expiresAt?: number }> {
  const { token, expiresAt } = await post(code);
  if (typeof token !== 'string' || !token) throw new Error('SESSION_MISSING');
  const expiry = typeof expiresAt === 'string' ? Date.parse(expiresAt) : NaN;
  return Number.isSafeInteger(expiry) ? { token, expiresAt: expiry } : { token };
}

export async function startGuest(code: string): Promise<string> {
  return (await openGuest(code)).token;
}

/** Waits between replays while the server is still processing the same key (409 IN_PROGRESS). */
export const IN_PROGRESS_DELAYS = [400, 900, 1800, 3000] as const;
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function sendOrder(
  code: string,
  token: string,
  attempt: Attempt,
  pause: (ms: number) => Promise<void> = wait,
): Promise<Receipt> {
  let result: Record<string, unknown>;
  for (let round = 0; ; round++) {
    try {
      result = await post(code, token, attempt);
      break;
    } catch (error) {
      const delay = IN_PROGRESS_DELAYS[round];
      const busy =
        error instanceof ApiError && error.status === 409 && error.message === 'IN_PROGRESS';
      if (!busy || delay === undefined) throw error;
      await pause(delay);
    }
  }
  if (
    !result.id ||
    typeof result.id !== 'string' ||
    !Array.isArray(result.items) ||
    !METHODS.includes(result.method as Method) ||
    !Number.isSafeInteger(result.totalMinor)
  )
    throw new Error('NO_RECEIPT');
  return result as unknown as Receipt;
}
