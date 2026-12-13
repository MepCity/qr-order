import type { MenuData, Method, Product } from '../types';
import * as cartStore from './cart';
import {
  adoptPending,
  clearPending,
  matchPending,
  pendingExpiry,
  readPending,
  savePending,
} from './pending';
import { findSent, recordSent, sameBasket } from './sent';
import { flagsFromIssues, type ShoppingAction } from './shoppingState';
import {
  classifyFailure,
  needsFreshMenu,
  releasePending,
  withoutPending,
  withoutToken,
  type Problem,
} from './submission';
import { withSubmitLock, type LockEnv } from './submitLock';

/*
 * Sending the cart, outside the component (Shopping) so it can be tested on its own. Every
 * decision about the cart, browser storage and the shopping state is made here, in one place;
 * Shopping only supplies the current cart, how to persist it and where to dispatch.
 */

export interface SubmitContext {
  /** Storage slot of the point (storageSlot.ts). */
  readonly slot: string;
  /** The QR token, for the API path. */
  readonly code: string;
  readonly policyVersion: MenuData['policy']['version'];
  readonly currency: MenuData['currency'];
  readonly products: ReadonlyMap<string, Product>;
  /** The latest persisted cart: async steps read it, not the render they started in. */
  readonly latest: () => cartStore.Cart;
  /** Saves and shows a cart; false when storage refused it. */
  readonly persist: (next: cartStore.Cart) => boolean;
  readonly dispatch: (action: ShoppingAction) => void;
  /** Fetches the menu again in place; false when it could not be fetched. */
  readonly refreshMenu: () => Promise<boolean>;
  /** Network calls (cart.ts); replaced in tests. */
  readonly api?: {
    readonly openGuest: typeof cartStore.openGuest;
    readonly sendOrder: typeof cartStore.sendOrder;
  };
  /** Cross-tab lock environment (submitLock.ts); replaced in tests. */
  readonly lock?: LockEnv;
}

/** Whether a submission of this tab is under way; shared by submit and keep-as-draft. */
export interface Busy {
  current: boolean;
}

/** The cart after `receipt` was recorded: empty, keeping the session for the next order. */
function recorded(current: cartStore.Cart, receipt: cartStore.Receipt): cartStore.Cart {
  const done: cartStore.Cart = { ...cartStore.emptyCart(), receipt };
  if (current.token) done.token = current.token;
  if (current.token && current.tokenExpiresAt) done.tokenExpiresAt = current.tokenExpiresAt;
  return done;
}

/**
 * Sends the cart once, waiting (bounded) for other tabs of the point first. `busy` is set for
 * exactly as long as this runs, and SUBMIT_END always follows SUBMIT_START.
 */
export async function submitCart(ctx: SubmitContext, payment: Method, busy: Busy): Promise<void> {
  if (busy.current) return;
  busy.current = true;
  ctx.dispatch({ type: 'SUBMIT_START' });
  try {
    // Another tab of this point may be sending a copy of this draft: wait for it, then decide
    // from what it stored (docs/api.md, Idempotency-Key).
    await withSubmitLock(ctx.slot, () => submitAlone(ctx, payment), ctx.lock);
  } finally {
    busy.current = false;
    ctx.dispatch({ type: 'SUBMIT_END' });
  }
}

/** One submission, under the lock. Exported for tests. */
export async function submitAlone(ctx: SubmitContext, payment: Method): Promise<void> {
  const { slot, persist, dispatch } = ctx;
  const api = ctx.api ?? cartStore;
  let current = ctx.latest();
  if (!current.pending) {
    const stored = readPending(slot);
    const match = matchPending(current, stored);
    if (match === 'adopt') {
      persist(adoptPending(current, stored));
      dispatch({ type: 'ADOPT_SHARED' });
      return;
    }
    // Another draft's attempt that this browser saw recorded is settled, whatever its tab did.
    if (match === 'elsewhere' && stored && findSent(slot, stored.key))
      clearPending(slot, stored.key);
    else if (match === 'elsewhere') {
      dispatch({ type: 'SUBMIT_REFUSED', problem: 'pendingElsewhere' });
      return;
    }
  }
  const retrying = !!current.pending;
  const attempt = cartStore.attemptFor(
    current,
    payment,
    ctx.policyVersion,
    ctx.currency,
    cartStore.deltaSnapshot(current.items, ctx.products),
  );
  const known = findSent(slot, attempt.key);
  if (known) {
    clearPending(slot, attempt.key);
    if (sameBasket(known, attempt.body)) {
      // Recorded from another tab: this one shows that order instead of sending it again.
      persist(recorded(current, known.receipt));
      dispatch({ type: 'SUBMIT_SUCCEEDED' });
    } else {
      persist(cartStore.withNewDraftKey(withoutPending(current)));
      dispatch({ type: 'SUBMIT_REFUSED', problem: 'alreadySent' });
    }
    return;
  }
  if (!retrying && cartStore.bodyTooLarge(attempt.body)) {
    dispatch({ type: 'SUBMIT_REFUSED', problem: 'tooLarge' });
    return;
  }
  let sent = false;
  try {
    let token = current.token;
    if (!token) {
      const guest = await api.openGuest(ctx.code);
      token = guest.token;
      current = { ...withoutToken(current), token };
      if (guest.expiresAt) current.tokenExpiresAt = guest.expiresAt;
      persist(current);
    }
    const expiresAt = pendingExpiry(Date.now(), current.tokenExpiresAt);
    const stored = { ...attempt, token, expiresAt };
    if (!persist({ ...current, pending: attempt }) || !savePending(slot, stored)) {
      if (!retrying) {
        clearPending(slot, attempt.key);
        persist(current);
      }
      dispatch({ type: 'SET_PROBLEM', problem: 'storage' });
      return;
    }
    sent = true;
    const receipt = await api.sendOrder(ctx.code, token, attempt);
    // Recorded before the pending entry goes, so another tab always finds one of the two.
    recordSent(slot, {
      key: attempt.key,
      body: attempt.body,
      receipt,
      sessionExpiresAt: current.tokenExpiresAt,
    });
    clearPending(slot, attempt.key);
    persist(recorded(current, receipt));
    dispatch({ type: 'SUBMIT_SUCCEEDED' });
  } catch (error) {
    const failure = classifyFailure(error, { retrying, sent });
    let next = ctx.latest();
    if (failure.dropPending) {
      clearPending(slot, next.pending?.key);
      next = withoutPending(next);
    }
    if (failure.dropToken) next = withoutToken(next);
    // The key is spent elsewhere; any other definite refusal recorded nothing under it.
    if (failure.problem === 'alreadySent') next = cartStore.withNewDraftKey(next);
    persist(next);
    const flags = failure.issues ? flagsFromIssues(next.items, failure.issues) : undefined;
    dispatch({ type: 'SUBMIT_REFUSED', problem: failure.problem, flags });
    // The menu loaded with the page is older than what the server just refused: recheck in place.
    if (needsFreshMenu(failure) && !(await ctx.refreshMenu()))
      dispatch({ type: 'SET_PROBLEM', problem: 'recheck' });
  }
}

/**
 * Turns an attempt whose outcome cannot be verified back into an editable draft, under a new key
 * (sending it again is a new order: the old key may have been recorded). Nothing happens while a
 * submission is under way; the reducer applies KEEP_AS_DRAFT whenever it is dispatched, so the
 * cart and the shopping state never disagree.
 */
export function keepAsDraft(ctx: SubmitContext, problem: Problem | undefined, busy: Busy): void {
  if (busy.current) return;
  const current = ctx.latest();
  clearPending(ctx.slot, current.pending?.key);
  ctx.persist(cartStore.withNewDraftKey(releasePending(current, problem === 'lost')));
  ctx.dispatch({ type: 'KEEP_AS_DRAFT' });
}
