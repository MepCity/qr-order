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
  totalMinor: number;
  policy: { method: Method };
  note: string;
  items: (Pick<CartItem, 'productId' | 'note' | 'quantity'> & {
    name: string;
    unitMinor: number;
  })[];
}

type Attempt = { key: string; body: Basket };
export type Cart = {
  items: CartItem[];
  note: string;
  method?: Method;
  token?: string;
  pending?: Attempt;
  receipt?: Receipt;
};

export const emptyCart = (): Cart => ({ items: [], note: '' });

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
  bytes[6] = (bytes[6]! & 15) | 64;
  bytes[8] = (bytes[8]! & 63) | 128;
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

const slot = (code: string) => 'qr:cart:v1:' + code;

export function saveCart(code: string, cart: Cart): boolean {
  try {
    sessionStorage.setItem(slot(code), JSON.stringify(cart));
    return true;
  } catch {
    return false;
  }
}

export function readCart(code: string): Cart {
  try {
    const raw = sessionStorage.getItem(slot(code));
    if (!raw) return emptyCart();
    const c: Cart = JSON.parse(raw);
    if (
      typeof c.note !== 'string' ||
      !Array.isArray(c.items) ||
      c.items.length > 40 ||
      c.items.some(
        (i) =>
          !i ||
          typeof i.productId !== 'string' ||
          !Number.isSafeInteger(i.expectedUnitMinor) ||
          i.expectedUnitMinor < 1 ||
          !Number.isInteger(i.quantity) ||
          i.quantity < 1 ||
          i.quantity > 20 ||
          typeof i.note !== 'string',
      ) ||
      (c.pending && (!c.token || !c.pending.body || typeof c.pending.key !== 'string')) ||
      (c.receipt &&
        (!Array.isArray(c.receipt.items) || typeof c.receipt.id !== 'string' || !c.receipt.policy))
    )
      return emptyCart();
    return c;
  } catch {
    return emptyCart();
  }
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function post(code: string, token?: string, attempt?: Attempt) {
  const path = '/api/v1/points/' + encodeURIComponent(code) + (attempt ? '/orders' : '/sessions');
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
  const result = await response.json();
  if (!response.ok) throw new ApiError(response.status, result?.message);
  return result;
}

export async function startGuest(code: string): Promise<string> {
  const { token } = await post(code);
  if (typeof token !== 'string' || !token) throw new Error('SESSION_MISSING');
  return token;
}

export async function sendOrder(code: string, token: string, attempt: Attempt): Promise<Receipt> {
  const result = await post(code, token, attempt);
  if (
    !result?.id ||
    !Array.isArray(result.items) ||
    !result.policy?.method ||
    !Number.isSafeInteger(result.totalMinor)
  )
    throw new Error('NO_RECEIPT');
  return result;
}
