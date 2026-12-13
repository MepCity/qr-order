import { ApiError, type Cart } from './cart';

export type Problem =
  | 'offline'
  | 'retry'
  | 'busy'
  | 'shared'
  | 'session'
  | 'closed'
  | 'storage'
  | 'recheck'
  | 'review'
  | 'invalid'
  | 'limit'
  | 'unknown'
  | 'lost'
  | 'released';

export type LineIssue = {
  productId: string;
  kind: 'unavailable' | 'price';
  currentUnitMinor?: number;
};

export type Failure = {
  problem: Problem;
  /** The server definitively did not record the attempt, so its key can be forgotten. */
  dropPending: boolean;
  /** The guest token was rejected and must not be reused. */
  dropToken: boolean;
  issues?: LineIssue[];
};

/** Problems that need the guest to decide, with staff, whether to send the bag again. */
export const UNVERIFIED: ReadonlySet<Problem> = new Set(['unknown', 'lost']);

/** Reads optional `details.items` from PRICE_CHANGED and ITEM_UNAVAILABLE responses. */
export function lineIssues(code: string, details: unknown): LineIssue[] | undefined {
  const items = (details as { items?: unknown } | null | undefined)?.items;
  if (!Array.isArray(items)) return undefined;
  const issues: LineIssue[] = [];
  for (const entry of items) {
    if (!entry || typeof entry !== 'object') continue;
    const { productId, reason, currentUnitMinor } = entry as Record<string, unknown>;
    if (typeof productId !== 'string' || !productId) continue;
    const priced = Number.isSafeInteger(currentUnitMinor) && (currentUnitMinor as number) > 0;
    const price =
      typeof reason === 'string' ? /PRICE/i.test(reason) : code === 'PRICE_CHANGED' || priced;
    issues.push(
      price && priced
        ? { productId, kind: 'price', currentUnitMinor: currentUnitMinor as number }
        : { productId, kind: price ? 'price' : 'unavailable' },
    );
  }
  return issues.length ? issues : undefined;
}

/**
 * Maps a failed submission to what the guest sees and what may be forgotten.
 * `retrying`: the attempt existed before this try, so an earlier request may have been recorded.
 * `sent`: this try reached the point of sending the order request.
 */
export function classifyFailure(
  error: unknown,
  { retrying, sent }: { retrying: boolean; sent: boolean },
): Failure {
  const keep = (problem: Problem): Failure => ({ problem, dropPending: false, dropToken: false });
  const drop = (problem: Problem, issues?: LineIssue[]): Failure => ({
    problem,
    dropPending: true,
    dropToken: false,
    ...(issues ? { issues } : {}),
  });
  if (!(error instanceof ApiError)) return keep(sent || retrying ? 'retry' : 'offline');
  const { status, message } = error;
  // Rate limited before any work: nothing was recorded by this request. A pending attempt is
  // kept as it is, so the guest's own retry later reuses its key. No automatic retry here.
  if (status === 429) return keep('busy');
  if (status === 401) {
    // An earlier try may have been recorded under the expired session. Never replay it with a
    // new key automatically: the guest has to choose after checking with staff.
    if (retrying) return keep('lost');
    return { problem: 'session', dropPending: true, dropToken: true };
  }
  if (status === 409 && message === 'REQUEST_KEY_REUSED') return keep('unknown');
  if (status === 409 && message === 'IN_PROGRESS') return keep('retry');
  if (status === 409 && (message === 'POINT_CLOSED' || message === 'ORDERING_CLOSED'))
    return drop('closed');
  if (message === 'TOTAL_LIMIT' || message === 'SPEND_LIMIT') return drop('limit');
  if (status === 400 || status === 422) return drop('invalid');
  if (status === 409) {
    const issues =
      message === 'PRICE_CHANGED' || message === 'ITEM_UNAVAILABLE'
        ? lineIssues(message, error.details)
        : undefined;
    return issues ? drop('review', issues) : drop('recheck');
  }
  return keep(sent || retrying ? 'retry' : 'offline');
}

/** Turns an unverifiable attempt back into an editable draft. Nothing is sent. */
export function releasePending(cart: Cart, dropToken: boolean): Cart {
  const { pending, token, tokenExpiresAt, ...rest } = cart;
  const draft: Cart = pending
    ? {
        ...rest,
        items: [...pending.body.items],
        note: pending.body.note,
        method: pending.body.payment,
      }
    : rest;
  return dropToken || !token
    ? draft
    : { ...draft, token, ...(tokenExpiresAt ? { tokenExpiresAt } : {}) };
}

export function withoutPending(cart: Cart): Cart {
  const { pending: _pending, ...rest } = cart;
  return rest;
}

export function withoutToken(cart: Cart): Cart {
  const { token: _token, tokenExpiresAt: _expiry, ...rest } = cart;
  return rest;
}
