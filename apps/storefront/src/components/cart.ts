import { CURRENCIES, ORDER_BODY_LIMIT_BYTES, utf8Length, type RoundState } from '@qr/domain';
import type { MenuData, Method, Product } from '../types';
import {
  OPTION_ID,
  normalizeSelections,
  selectionKey,
  selectionProblem,
  unitPrice,
  validSelections,
  type Selection,
} from './options';
import { STORAGE_PREFIX } from './storageSlot';

export type CartItem = {
  productId: string;
  /** Menu price plus the deltas of `selections`, as the guest confirmed it. */
  expectedUnitMinor: number;
  quantity: number;
  note: string;
  /** Always in normalizeSelections form; empty for a product without options. */
  selections: Selection[];
};

export type Basket = {
  items: CartItem[];
  note: string;
  payment: Method;
  policyVersion: MenuData['policy']['version'];
  /** The menu currency the guest saw the prices in; the API refuses another (CURRENCY_CHANGED). */
  currency: MenuData['currency'];
};

export interface ReceiptSelection {
  /** Ids of the group and choice; absent from receipts of an older API. */
  groupId?: string;
  choiceId?: string;
  groupName: string;
  choiceName: string;
  priceDeltaMinor: number;
}

export interface Receipt {
  id: string;
  state: RoundState;
  method: Method;
  currency: string;
  totalMinor: number;
  note: string;
  createdAt: string;
  items: (Pick<CartItem, 'productId' | 'note' | 'quantity'> & {
    name: string;
    /** Including the selected options. */
    unitMinor: number;
    /** Copies taken at order time, in the branch language. */
    selections: ReceiptSelection[];
  })[];
}

/**
 * One submission of a draft. `deltas` is a client-only copy of the option surcharges shown when
 * it was made ("groupId:choiceId" → minor units), so a waiting attempt keeps showing what it
 * sends even after the menu changes; it is never sent.
 */
export type Attempt = { key: string; body: Basket; deltas?: Record<string, number> };
export type Cart = {
  items: CartItem[];
  note: string;
  /**
   * The Idempotency-Key of this draft (docs/api.md): created when the draft first gets a line,
   * copied with the tab storage into a tab opened from this one, and replaced only after the
   * draft was recorded or the guest chose to send it as a new order.
   */
  draftKey?: string;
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

export function makeItem(
  product: Product,
  quantity: number,
  note: string,
  selections: readonly Selection[] = [],
): CartItem {
  const chosen = normalizeSelections(selections);
  return {
    productId: product.id,
    expectedUnitMinor: unitPrice(product, chosen),
    quantity,
    note: note.normalize().trim(),
    selections: chosen,
  };
}

/** Lines that are the same order: same product, options, note and confirmed price. */
const sameOrder = (a: CartItem, b: CartItem) =>
  a.productId === b.productId &&
  a.note === b.note &&
  a.expectedUnitMinor === b.expectedUnitMinor &&
  selectionKey(a.selections) === selectionKey(b.selections);

export function chosenMethod(cart: Cart, methods: readonly Method[]): Method | undefined {
  if (cart.pending) return cart.pending.body.payment;
  if (cart.method && methods.includes(cart.method)) return cart.method;
  return methods.length === 1 ? methods[0] : undefined;
}

/** What one addition did, so that exactly it can be undone. */
export type Addition = {
  /** The line that now holds the addition (new, or an equal line whose quantity grew). */
  line: CartItem;
  quantity: number;
  before: CartItem[];
  after: CartItem[];
};

/**
 * Adds a product with its options. An equal line (sameOrder) grows instead of a second line
 * appearing, while it stays within 20; selections the menu would refuse add nothing.
 */
export function addLine(
  cart: Cart,
  product: Product,
  quantity = 1,
  note = '',
  selections: readonly Selection[] = [],
): { cart: Cart; added?: Addition } {
  if (
    cart.pending ||
    !product.available ||
    !Number.isInteger(quantity) ||
    quantity < 1 ||
    quantity > 20 ||
    selectionProblem(product.optionGroups, normalizeSelections(selections))
  )
    return { cart };
  const item = makeItem(product, quantity, note, selections);
  const index = cart.items.findIndex(
    (line) => sameOrder(line, item) && line.quantity + quantity <= 20,
  );
  const previous = cart.items[index];
  if (previous) {
    const line = sameLine(previous, { ...previous, quantity: previous.quantity + quantity });
    const after = cart.items.map((l, i) => (i === index ? line : l));
    return {
      cart: { ...cart, items: after },
      added: { line, quantity, before: cart.items, after },
    };
  }
  if (cart.items.length >= 40) return { cart };
  const after = [...cart.items, item];
  return {
    cart: { ...cart, items: after },
    added: { line: item, quantity, before: cart.items, after },
  };
}

export function addProduct(
  cart: Cart,
  product: Product,
  quantity = 1,
  note = '',
  selections: readonly Selection[] = [],
): Cart {
  return addLine(cart, product, quantity, note, selections).cart;
}

/** Only reverse the addition while the lines are still exactly what it left. */
export function undoAddition(cart: Cart, added: Addition): Cart {
  if (cart.pending || cart.items !== added.after) return cart;
  return { ...cart, items: added.before };
}

export function setCartLineQuantity(cart: Cart, index: number, quantity: number): Cart {
  const items =
    quantity === 0
      ? cart.items.filter((_, i) => i !== index)
      : cart.items.map((l, i) => (i === index ? sameLine(l, { ...l, quantity }) : l));
  return { ...cart, items, note: items.length ? cart.note : '' };
}

export type DecrementResult =
  | { readonly kind: 'updated'; readonly cart: Cart }
  | { readonly kind: 'openBag'; readonly cart: Cart }
  | { readonly kind: 'noop'; readonly cart: Cart };

const isPlainLine = (line: CartItem, productId: string) =>
  line.productId === productId && line.selections.length === 0 && line.note === '';

/**
 * Decrements the plain line (no options, empty line note) of `productId` by one, removing it at
 * zero. If only customised lines exist for `productId`, leaves `cart` unchanged and tells the
 * caller to open the bag instead of silently dropping customisations. Returns `noop` when the
 * order is pending, the product is unavailable/unknown, or no line matches.
 */
export function decrementProduct(
  cart: Cart,
  productId: string,
  products?: ReadonlyMap<string, Product>,
): DecrementResult {
  if (cart.pending) return { kind: 'noop', cart };
  if (products) {
    const product = products.get(productId);
    if (!product || !product.available) return { kind: 'noop', cart };
  }
  let plainIndex = -1;
  let hasAnyLine = false;
  for (let i = cart.items.length - 1; i >= 0; i--) {
    const line = cart.items[i];
    if (!line || line.productId !== productId) continue;
    hasAnyLine = true;
    if (isPlainLine(line, productId)) {
      plainIndex = i;
      break;
    }
  }
  if (plainIndex >= 0) {
    const line = cart.items[plainIndex];
    if (!line) return { kind: 'noop', cart };
    return { kind: 'updated', cart: setCartLineQuantity(cart, plainIndex, line.quantity - 1) };
  }
  return hasAnyLine ? { kind: 'openBag', cart } : { kind: 'noop', cart };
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

/** A random (version 4) UUID for an Idempotency-Key. */
export function newRequestKey(): string {
  // getRandomValues is also available on local, non-TLS preview hosts.
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  // Indexes 6 and 8 always exist in 16 bytes; `?? 0` only satisfies noUncheckedIndexedAccess.
  bytes[6] = ((bytes[6] ?? 0) & 15) | 64;
  bytes[8] = ((bytes[8] ?? 0) & 63) | 128;
  const hex = Array.from(bytes, (n) => n.toString(16).padStart(2, '0')).join('');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join('-');
}

/** A draft with lines has a key; an empty one without a waiting attempt has none. */
export function withDraftKey(cart: Cart): Cart {
  if (cart.items.length && !cart.draftKey) return { ...cart, draftKey: newRequestKey() };
  if (!cart.items.length && !cart.pending && cart.draftKey) {
    const { draftKey: _key, ...rest } = cart;
    return rest;
  }
  return cart;
}

/** The same draft under a new key: the old one is spent (recorded, or given up by the guest). */
export function withNewDraftKey(cart: Cart): Cart {
  return { ...cart, draftKey: newRequestKey() };
}

/** The option surcharges `items` are shown with in the menu at hand (see Attempt.deltas). */
export function deltaSnapshot(
  items: readonly CartItem[],
  products: ReadonlyMap<string, Product>,
): Record<string, number> {
  const deltas: Record<string, number> = {};
  for (const line of items) {
    const groups = products.get(line.productId)?.optionGroups ?? [];
    for (const { groupId, choiceIds } of line.selections) {
      const choices = groups.find((g) => g.id === groupId)?.choices ?? [];
      for (const id of choiceIds) {
        const delta = choices.find((c) => c.id === id)?.priceDeltaMinor;
        if (delta !== undefined) deltas[groupId + ':' + id] = delta;
      }
    }
  }
  return deltas;
}

export function attemptFor(
  cart: Cart,
  payment: Method,
  policyVersion: Basket['policyVersion'],
  currency: Basket['currency'],
  deltas?: Record<string, number>,
): Attempt {
  if (cart.pending) return cart.pending;
  return {
    key: cart.draftKey ?? newRequestKey(),
    body: { items: cart.items, note: cart.note, payment, policyVersion, currency },
    ...(deltas ? { deltas } : {}),
  };
}

/** Whether the API would refuse `body` for its size (413); measured as the bytes sent. */
export const bodyTooLarge = (body: Basket) =>
  utf8Length(JSON.stringify(body)) > ORDER_BODY_LIMIT_BYTES;

export const METHODS: readonly Method[] = ['ONLINE', 'PAY_LATER', 'ROOM_CHARGE', 'ON_DELIVERY'];

function isCartItem(item: unknown): item is CartItem {
  if (!item || typeof item !== 'object') return false;
  const { productId, expectedUnitMinor, quantity, note, selections } = item as Record<
    string,
    unknown
  >;
  return (
    typeof productId === 'string' &&
    typeof expectedUnitMinor === 'number' &&
    Number.isSafeInteger(expectedUnitMinor) &&
    expectedUnitMinor >= 1 &&
    typeof quantity === 'number' &&
    Number.isInteger(quantity) &&
    quantity >= 1 &&
    quantity <= 20 &&
    typeof note === 'string' &&
    // A line stored before options existed has none: the whole record is discarded.
    validSelections(selections)
  );
}

export function validItems(items: unknown): items is CartItem[] {
  return Array.isArray(items) && items.length <= 40 && items.every(isCartItem);
}

export const REQUEST_KEY = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DELTA_KEY = /^[a-z0-9-]{1,64}:[a-z0-9-]{1,64}$/;

function validDeltas(value: unknown): boolean {
  if (value === undefined) return true;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const entries = Object.entries(value);
  return (
    entries.length <= 400 &&
    entries.every(([key, delta]) => DELTA_KEY.test(key) && Number.isSafeInteger(delta))
  );
}

export function validAttempt(value: unknown): value is Attempt {
  if (!value || typeof value !== 'object') return false;
  const { key, body, deltas } = value as Partial<Attempt>;
  return (
    typeof key === 'string' &&
    REQUEST_KEY.test(key) &&
    validDeltas(deltas) &&
    !!body &&
    typeof body === 'object' &&
    validItems(body.items) &&
    body.items.length > 0 &&
    typeof body.note === 'string' &&
    [...body.note].length <= 300 &&
    METHODS.includes(body.payment) &&
    typeof body.policyVersion === 'string' &&
    /^[a-f0-9]{32}$/.test(body.policyVersion) &&
    (CURRENCIES as readonly unknown[]).includes(body.currency)
  );
}

const isInt = (value: unknown) => Number.isSafeInteger(value);

function isReceiptLine(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  const { productId, name, quantity, unitMinor, note, selections } = value as Record<
    string,
    unknown
  >;
  return (
    typeof productId === 'string' &&
    typeof name === 'string' &&
    isInt(quantity) &&
    isInt(unitMinor) &&
    typeof note === 'string' &&
    Array.isArray(selections) &&
    selections.every((entry: unknown) => {
      if (!entry || typeof entry !== 'object') return false;
      const { groupId, choiceId, groupName, choiceName, priceDeltaMinor } = entry as Record<
        string,
        unknown
      >;
      const id = (value: unknown) =>
        value === undefined || (typeof value === 'string' && OPTION_ID.test(value));
      return (
        id(groupId) &&
        id(choiceId) &&
        typeof groupName === 'string' &&
        typeof choiceName === 'string' &&
        isInt(priceDeltaMinor)
      );
    })
  );
}

/** Shape check for the last receipt read back from tab storage; rendering trusts it after. */
export function validReceipt(value: unknown): value is Receipt {
  if (!value || typeof value !== 'object') return false;
  const { id, method, totalMinor, note, items } = value as Record<string, unknown>;
  return (
    typeof id === 'string' &&
    METHODS.includes(method as Method) &&
    isInt(totalMinor) &&
    typeof note === 'string' &&
    Array.isArray(items) &&
    items.every(isReceiptLine)
  );
}

/**
 * `point` is the storage slot of the point (storageSlot.ts); null means no usable storage. The
 * version is in STORAGE_PREFIX, with the rule for changing what is stored.
 */
const slot = (point: string) => STORAGE_PREFIX.cart + point;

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
      (c.draftKey !== undefined &&
        (typeof c.draftKey !== 'string' || !REQUEST_KEY.test(c.draftKey))) ||
      (c.pending && (!c.token || !validAttempt(c.pending))) ||
      (c.receipt !== undefined && !validReceipt(c.receipt))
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
