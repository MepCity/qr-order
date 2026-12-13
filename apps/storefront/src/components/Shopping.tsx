'use client';
import { useEffect, useMemo, useReducer, useRef, useState, type ReactNode } from 'react';
import type { I18n } from '../i18n';
import type { MenuData, Product } from '../types';
import * as cartStore from './cart';
import CartPanel from './CartPanel';
import { lineState } from './lineState';
import { missingGroups, prunePicks, requiresChoice, toSelections } from './options';
import { adoptPending, clearPending, pendingExpiry, readPending, savePending } from './pending';
import ProductPanel from './ProductPanel';
import ReceiptPanel from './ReceiptPanel';
import { AddedFeedback } from './ShoppingParts';
import * as uiState from './shoppingState';
import { classifyFailure, releasePending, withoutPending, withoutToken } from './submission';
import s from '@qr/guest-theme/Shopping.module.css';

export interface Props {
  data: MenuData;
  code: string;
  /** Storage key of the point (storageSlot.ts). */
  slot: string;
  i18n: I18n;
  /** Fetches the menu again in place (Storefront); false when it could not be fetched. */
  refreshMenu: () => Promise<boolean>;
  children: (props: {
    onSelect: (p: Product) => void;
    onQuickAdd: (p: Product) => void;
    onCart: () => void;
    count: number;
    totalMinor: number;
    quantities: ReadonlyMap<string, number>;
  }) => ReactNode;
}

export default function Shopping(props: Props) {
  return <ShoppingAtPoint key={props.code} {...props} />;
}

function ShoppingAtPoint({ data, code, slot, i18n, refreshMenu, children }: Props) {
  const products = useMemo(() => new Map(data.items.map((p) => [p.id, p])), [data.items]);
  const [cart, setCart] = useState<cartStore.Cart>(cartStore.emptyCart);
  // Async handlers read the latest persisted cart here, not the render they started in.
  const latest = useRef<cartStore.Cart>(cart);
  const [ui, dispatch] = useReducer(uiState.shoppingReducer, uiState.initialShoppingState);
  const lock = useRef(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);

  // A refreshed menu replaces the products: an open product dialog follows it, so it never
  // offers choices or prices the menu no longer has.
  const item =
    ui.selected && (products.get(ui.selected.id) ?? { ...ui.selected, available: false });
  const picks = item
    ? prunePicks(item.optionGroups, ui.chosenPicks, ui.refusedChoices)
    : ui.chosenPicks;
  const lines = cart.items;
  const { totalMinor, count } = cartStore.totals(lines);
  const frozen = !!cart.pending || ui.busy;
  const payment = cartStore.chosenMethod(cart, data.policy.methods);
  const states = lines.map((line) =>
    lineState(line, products.get(line.productId), ui.flags.get(cartStore.lineKey(line))),
  );
  const selections = item ? toSelections(item.optionGroups, picks) : [];
  const missing = item ? missingGroups(item.optionGroups, picks) : [];

  useEffect(() => {
    const own = cartStore.readCart(slot);
    const restored = adoptPending(own, readPending(slot));
    latest.current = restored;
    setCart(restored);
    if (restored !== own) cartStore.saveCart(slot, restored);
    if (restored.pending)
      dispatch({ type: 'RESTORE_PENDING', problem: restored === own ? 'retry' : 'shared' });
  }, [slot]);

  const open = ui.panel !== null;
  useEffect(() => {
    const modal = dialog.current;
    if (!modal || !open) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    if (!modal.open) modal.showModal();
    return () => {
      modal.close();
      document.body.style.overflow = previous;
    };
  }, [open]);

  useEffect(() => {
    if (!ui.panel) return;
    heading.current?.focus({ preventScroll: true });
    dialog.current?.querySelector('[data-scroll]')?.scrollTo(0, 0);
  }, [ui.panel]);

  useEffect(() => {
    if (!ui.added || ui.keepUndo) return;
    const timer = window.setTimeout(() => dispatch({ type: 'DISMISS_ADDED' }), 4500);
    return () => window.clearTimeout(timer);
  }, [ui.added, ui.keepUndo]);

  function persist(next: cartStore.Cart) {
    latest.current = next;
    setCart(next);
    return cartStore.saveCart(slot, next);
  }
  const close = () => {
    if (!lock.current) dispatch({ type: 'CLOSE_PANEL' });
  };
  const openCart = () =>
    dispatch({ type: 'OPEN_CART', hasLines: lines.length > 0, hasReceipt: !!cart.receipt });

  function select(product: Product, editing?: number) {
    if (frozen || (editing === undefined && lines.length >= 40)) return openCart();
    const line = editing === undefined ? undefined : lines[editing];
    const state = editing === undefined ? undefined : states[editing];
    dispatch({ type: 'OPEN_PRODUCT', product, editing, line, lineState: state });
  }
  function add(product: Product, quantity = 1, itemNote = '', chosen = selections) {
    if (frozen) return openCart();
    const { cart: next, added } = cartStore.addLine(cart, product, quantity, itemNote, chosen);
    if (!added) {
      if (lines.length >= 40) openCart();
      return;
    }
    persist(next);
    dispatch({ type: 'ITEM_ADDED', addition: added });
  }
  function quickAdd(product: Product) {
    if (requiresChoice(product)) select(product);
    else add(product, 1, '', []);
  }
  function undo() {
    if (!ui.added || frozen) return;
    const next = cartStore.undoAddition(cart, ui.added);
    if (next !== cart) persist(next);
    dispatch({ type: 'UNDO_ADDED' });
  }
  function saveItem() {
    if (!item?.available || frozen) return;
    if (missing.length) {
      dispatch({ type: 'SHOW_MISSING' });
      const selector = `[data-testid="group-${missing[0]?.id}"] input:not(:disabled)`;
      requestAnimationFrame(() =>
        dialog.current?.querySelector<HTMLInputElement>(selector)?.focus(),
      );
      return;
    }
    if (ui.editing === undefined) return add(item, ui.qty, ui.note);
    const edited = lines[ui.editing];
    persist(uiState.replaceCartLine(cart, ui.editing, item, ui.qty, ui.note, selections));
    dispatch({ type: 'LINE_UPDATED', clearedFlagKey: edited && cartStore.lineKey(edited) });
  }
  function changeQuantity(index: number, quantity: number) {
    if (frozen || quantity > 20) return;
    persist(uiState.setCartLineQuantity(cart, index, quantity));
    dispatch({ type: 'CLEAR_PROBLEM' });
  }
  async function submit() {
    const blocked = states.some((state) => state.kind !== 'ok');
    if (lock.current || !payment || !lines.length || (!cart.pending && blocked)) return;
    let current = latest.current;
    if (!current.pending) {
      const adopted = adoptPending(current, readPending(slot));
      if (adopted !== current) {
        persist(adopted);
        dispatch({ type: 'ADOPT_SHARED' });
        return;
      }
    }
    lock.current = true;
    dispatch({ type: 'SUBMIT_START' });
    const retrying = !!current.pending;
    let sent = false;
    try {
      let token = current.token;
      if (!token) {
        const guest = await cartStore.openGuest(code);
        token = guest.token;
        current = { ...withoutToken(current), token };
        if (guest.expiresAt) current.tokenExpiresAt = guest.expiresAt;
        persist(current);
      }
      const attempt = cartStore.attemptFor(current, payment, data.policy.version);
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
      const receipt = await cartStore.sendOrder(code, token, attempt);
      clearPending(slot, attempt.key);
      const done: cartStore.Cart = { ...cartStore.emptyCart(), token, receipt };
      if (current.tokenExpiresAt) done.tokenExpiresAt = current.tokenExpiresAt;
      persist(done);
      dispatch({ type: 'SUBMIT_SUCCEEDED' });
    } catch (error) {
      const failure = classifyFailure(error, { retrying, sent });
      let next = latest.current;
      if (failure.dropPending) {
        clearPending(slot, next.pending?.key);
        next = withoutPending(next);
      }
      if (failure.dropToken) next = withoutToken(next);
      persist(next);
      const flags = failure.issues
        ? uiState.flagsFromIssues(next.items, failure.issues)
        : undefined;
      dispatch({ type: 'SUBMIT_REFUSED', problem: failure.problem, flags });
      // The menu loaded with the page is older than what the server just refused: recheck in place.
      if (failure.issues && !(await refreshMenu()))
        dispatch({ type: 'SET_PROBLEM', problem: 'recheck' });
    } finally {
      lock.current = false;
      dispatch({ type: 'SUBMIT_END' });
    }
  }
  function keepAsDraft() {
    if (lock.current) return;
    clearPending(slot, latest.current.pending?.key);
    persist(releasePending(latest.current, ui.problem === 'lost'));
    dispatch({ type: 'KEEP_AS_DRAFT' });
  }

  return (
    <>
      {children({
        onSelect: (p) => select(p),
        onQuickAdd: quickAdd,
        quantities: uiState.productQuantities(lines),
        onCart: openCart,
        count,
        totalMinor,
      })}
      <AddedFeedback
        added={ui.added}
        product={ui.added && products.get(ui.added.line.productId)}
        undone={ui.undone}
        visible={!ui.panel}
        i18n={i18n}
        onKeepChange={(keep) => dispatch({ type: 'SET_KEEP_UNDO', keep })}
        onUndo={undo}
      />
      <dialog
        className={s.dialog}
        ref={dialog}
        aria-labelledby="shopping-title"
        onCancel={(e) => {
          e.preventDefault();
          close();
        }}
        onClick={(e) => {
          if (e.target === dialog.current) close();
        }}
      >
        {ui.panel && (
          <div className={s.sheet} lang={i18n.ui}>
            {ui.panel === 'product' && item && (
              <ProductPanel
                item={item}
                data={data}
                draft={ui}
                picks={picks}
                frozen={frozen}
                i18n={i18n}
                headingRef={heading}
                onBack={openCart}
                onClose={close}
                onQtyChange={(qty) => dispatch({ type: 'SET_QTY', qty })}
                onNoteChange={(note) => dispatch({ type: 'SET_NOTE', note })}
                onPicksChange={(next) => dispatch({ type: 'SET_PICKS', picks: next })}
                onSave={saveItem}
              />
            )}
            {ui.panel === 'cart' && (
              <CartPanel
                data={data}
                cart={cart}
                states={states}
                products={products}
                busy={ui.busy}
                problem={ui.problem}
                i18n={i18n}
                headingRef={heading}
                onClose={close}
                onOpenReceipt={() => dispatch({ type: 'OPEN_RECEIPT' })}
                onEditLine={(p, i) => select(p, i)}
                onChangeQuantity={changeQuantity}
                onOrderNoteChange={(note) => persist({ ...cart, note })}
                onPaymentChange={(method) => persist({ ...cart, method })}
                onKeepAsDraft={keepAsDraft}
                onReload={() => location.reload()}
                onAcceptPrices={() => persist(uiState.acceptCartPrices(cart, states))}
                onSubmit={() => void submit()}
              />
            )}
            {ui.panel === 'receipt' && cart.receipt && (
              <ReceiptPanel
                receipt={cart.receipt}
                data={data}
                products={products}
                hasLines={lines.length > 0}
                busy={ui.busy}
                i18n={i18n}
                headingRef={heading}
                onClose={close}
                onBackToCart={openCart}
              />
            )}
          </div>
        )}
      </dialog>
    </>
  );
}
