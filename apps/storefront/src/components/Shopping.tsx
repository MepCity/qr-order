'use client';
import {
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type { I18n } from '../i18n';
import type { MenuData, Product } from '../types';
import BillPanel from './BillPanel';
import * as cartStore from './cart';
import CartPanel from './CartPanel';
import GuestOrdersPanel from './GuestOrdersPanel';
import { GuestServiceBar } from './GuestServiceBar';
import { lineState } from './lineState';
import { missingGroups, prunePicks, requiresChoice, toSelections } from './options';
import { OrdersDock } from './OrdersDock';
import { restorePrompted } from './payStorage';
import { adoptPending, readPending } from './pending';
import ProductPanel from './ProductPanel';
import ReceiptPanel from './ReceiptPanel';
import { AddedFeedback } from './ShoppingParts';
import * as uiState from './shoppingState';
import { withoutToken } from './submission';
import { keepAsDraft, submitCart, type SubmitContext } from './submitFlow';
import { useShoppingPay, type GuestRuntime } from './useShoppingPay';
import { useGuestRounds } from './useGuestRounds';
import { useWaiterCall } from './useWaiterCall';
import ops from '@qr/guest-theme/Orders.module.css';
import s from '@qr/guest-theme/Shopping.module.css';

export type { GuestRuntime };

export interface Props extends Partial<GuestRuntime> {
  data: MenuData;
  code: string;
  /** Storage key of the point (storageSlot.ts). */
  slot: string;
  i18n: I18n;
  /** Fetches the menu again in place (Storefront); false when it could not be fetched. */
  refreshMenu: () => Promise<boolean>;
  /** Called when joining the table fails with 409 TABLE_BUSY. */
  onTableBusy?: () => void;
  /** The guest status poll interval; only the lab shortens it (QR_GUEST_POLL_MS). */
  pollMs?: number | undefined;
  children: (props: {
    onSelect: (p: Product) => void;
    onQuickAdd: (p: Product) => void;
    onQuickRemove: (p: Product) => void;
    onCart: () => void;
    count: number;
    totalMinor: number;
    quantities: ReadonlyMap<string, number>;
    plainProducts: ReadonlySet<string>;
    serviceBar: ReactNode;
  }) => ReactNode;
}

export default function Shopping(props: Props) {
  return <ShoppingAtPoint key={props.code} {...props} />;
}

function ShoppingAtPoint({
  data,
  code,
  slot,
  i18n,
  refreshMenu,
  onTableBusy,
  pollMs,
  localMode = false,
  children,
}: Props) {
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
    lineState(
      line,
      products.get(line.productId),
      ui.flags.get(cartStore.lineKey(line)),
      data.notes,
    ),
  );
  // The point stopped taking notes: a note still in the draft must go before it can be sent.
  const orderNoteRefused = !data.notes && !!cart.note;
  const selections = item ? toSelections(item.optionGroups, picks) : [];
  const missing = item ? missingGroups(item.optionGroups, picks) : [];

  useEffect(() => {
    const own = cartStore.readCart(slot);
    const adopted = adoptPending(own, readPending(slot));
    const restored = cartStore.withDraftKey(adopted);
    latest.current = restored;
    setCart(restored);
    if (restored !== own) cartStore.saveCart(slot, restored);
    if (restored.pending)
      dispatch({ type: 'RESTORE_PENDING', problem: adopted === own ? 'retry' : 'shared' });
    else if (restorePrompted(slot, restored.receipt?.id)) dispatch({ type: 'OPEN_RECEIPT' });
  }, [slot]);

  // Choices the server refused stay refused only while the menu does not offer them again.
  useEffect(() => dispatch({ type: 'MENU_REFRESHED', products }), [products]);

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

  const persist = useCallback(
    (next: cartStore.Cart) => {
      const keyed = cartStore.withDraftKey(next);
      latest.current = keyed;
      setCart(keyed);
      return cartStore.saveCart(slot, keyed);
    },
    [slot],
  );

  const handleSessionEnded = useCallback(() => {
    if (latest.current.token) persist(withoutToken(latest.current));
  }, [persist]);

  const handleTokenOpened = useCallback(
    (token: string, expiresAt?: number) => {
      const next: cartStore.Cart =
        expiresAt !== undefined
          ? { ...latest.current, token, tokenExpiresAt: expiresAt }
          : { ...latest.current, token };
      persist(next);
    },
    [persist],
  );

  const handleTableBusy = useCallback(() => {
    onTableBusy?.();
  }, [onTableBusy]);

  const guestRounds = useGuestRounds({
    code,
    token: cart.token,
    i18n,
    onSessionEnded: handleSessionEnded,
    activeMs: pollMs,
  });

  const waiterCall = useWaiterCall({
    code,
    token: cart.token,
    i18n,
    onTokenOpened: handleTokenOpened,
    onSessionEnded: handleSessionEnded,
    onTableBusy: handleTableBusy,
    serverCalls: guestRounds.calls,
    onLocalChange: guestRounds.noteLocalChange,
  });

  const pay = useShoppingPay(
    { code, slot, localMode, cart, dispatch },
    { guestRounds, ui, latest, persist, onSessionEnded: handleSessionEnded },
  );

  const receiptId = cart.receipt?.id;
  const refreshRoundsNow = guestRounds.refreshNow;
  useEffect(() => {
    if (receiptId && cart.token) refreshRoundsNow();
  }, [receiptId, cart.token, refreshRoundsNow]);

  useEffect(() => {
    if (ui.problem === 'tableBusy') onTableBusy?.();
  }, [ui.problem, onTableBusy]);

  const liveRound = useMemo(
    () => (cart.receipt ? guestRounds.rounds.find((r) => r.id === cart.receipt?.id) : undefined),
    [cart.receipt, guestRounds.rounds],
  );
  const flow = (): SubmitContext => ({
    slot,
    code,
    policyVersion: data.policy.version,
    currency: data.currency,
    products,
    latest: () => latest.current,
    persist,
    dispatch,
    refreshMenu,
  });
  const close = () => {
    if (!lock.current) dispatch({ type: 'CLOSE_PANEL' });
  };
  const sheet = { data, i18n, busy: ui.busy, headingRef: heading, onClose: close };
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
  function quickRemove(product: Product) {
    if (frozen) return openCart();
    const result = cartStore.decrementProduct(cart, product.id, products);
    if (result.kind === 'openBag') return openCart();
    if (result.kind === 'noop') return;
    persist(result.cart);
    dispatch({ type: 'DISMISS_ADDED' });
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
  function submit() {
    const blocked = states.some((state) => state.kind !== 'ok') || orderNoteRefused;
    if (lock.current || !payment || !lines.length || (!cart.pending && blocked)) return;
    void submitCart(flow(), payment, lock);
  }

  return (
    <>
      {children({
        onSelect: (p) => select(p),
        onQuickAdd: quickAdd,
        onQuickRemove: quickRemove,
        quantities: uiState.productQuantities(lines),
        plainProducts: uiState.productsWithPlainLine(lines),
        onCart: openCart,
        count,
        totalMinor,
        serviceBar: (
          <GuestServiceBar enabled={data.callWaiter === true} state={waiterCall} i18n={i18n} />
        ),
      })}
      <span className={ops.sr} role="status" aria-live="polite" data-testid="order-status-live">
        {guestRounds.announcement}
      </span>
      {!ui.panel && <OrdersDock {...pay.dock} raised={count > 0} i18n={i18n} />}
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
            <div className={s.handle} aria-hidden="true" />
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
                onKeepAsDraft={() => keepAsDraft(flow(), ui.problem, lock)}
                onReload={() => location.reload()}
                onAcceptPrices={() => persist(uiState.acceptCartPrices(cart, states))}
                onSubmit={submit}
              />
            )}
            {ui.panel === 'receipt' && cart.receipt && (
              <ReceiptPanel
                receipt={cart.receipt}
                liveRound={liveRound}
                {...pay.receipt}
                roundCount={guestRounds.rounds.length}
                withdrawBusy={guestRounds.withdrawBusyId === cart.receipt.id}
                withdrawMessage={guestRounds.withdrawMessage}
                data={data}
                products={products}
                hasLines={lines.length > 0}
                busy={ui.busy}
                i18n={i18n}
                headingRef={heading}
                onClose={close}
                onBackToCart={openCart}
                onOpenOrders={() => dispatch({ type: 'OPEN_ORDERS' })}
                onWithdraw={guestRounds.withdraw}
              />
            )}
            {ui.panel === 'orders' && (
              <GuestOrdersPanel
                rounds={guestRounds.rounds}
                {...pay.orders}
                data={data}
                busy={ui.busy}
                withdrawBusyId={guestRounds.withdrawBusyId}
                withdrawMessage={guestRounds.withdrawMessage}
                i18n={i18n}
                headingRef={heading}
                onClose={close}
                onWithdraw={guestRounds.withdraw}
              />
            )}
            {ui.panel === 'bill' && <BillPanel {...pay.bill} {...sheet} />}
          </div>
        )}
      </dialog>
    </>
  );
}
