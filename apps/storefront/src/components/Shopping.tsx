'use client';
import { formatPrice, localName, pointLabel } from './formatting';

import { useMemo, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  ArrowLeft,
  Check,
  ChevronRight,
  CircleCheck,
  Coffee,
  CreditCard,
  DoorOpen,
  MapPin,
  Minus,
  Pencil,
  Plus,
  ReceiptText,
  ShoppingBag,
  Trash2,
  Truck,
  Undo2,
  X,
} from 'lucide-react';
import type { MenuData, Product, Lang } from '../types';
import { guestTheme } from '@qr/guest-theme';
import {
  addLine,
  chosenMethod,
  undoAddition,
  type Addition,
  attemptFor,
  emptyCart,
  lineKey,
  makeItem,
  openGuest,
  readCart,
  sameLine,
  saveCart,
  sendOrder,
  totals,
  type Cart,
} from './cart';
import { lineState } from './lineState';
import OptionPicker from './OptionPicker';
import {
  chosenLabels,
  missingGroups,
  picksFrom,
  prunePicks,
  requiresChoice,
  toSelections,
  unitPrice,
  type Picks,
} from './options';
import { adoptPending, clearPending, pendingExpiry, readPending, savePending } from './pending';
import {
  UNVERIFIED,
  classifyFailure,
  issuesByLine,
  releasePending,
  withoutPending,
  withoutToken,
  type LineIssue,
  type Problem,
} from './submission';
import s from '@qr/guest-theme/Shopping.module.css';

interface Props {
  data: MenuData;
  code: string;
  /** Storage key of the point (storageSlot.ts). */
  slot: string;
  lang: Lang;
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

const methods = {
  PAY_LATER: { icon: ReceiptText, tr: 'Masadan kalkarken öde', en: 'Pay at the end' },
  ONLINE: { icon: CreditCard, tr: 'Şimdi öde', en: 'Pay now' },
  ROOM_CHARGE: { icon: DoorOpen, tr: 'Oda hesabına yaz', en: 'Charge to room' },
  ON_DELIVERY: { icon: Truck, tr: 'Teslimatta öde', en: 'Pay on delivery' },
};

type Panel = 'cart' | 'product' | 'receipt' | null;

export default function Shopping(props: Props) {
  return <ShoppingAtPoint key={props.code} {...props} />;
}

function ShoppingAtPoint({ data, code, slot, lang, refreshMenu, children }: Props) {
  const t = (tr: string, en: string) => (lang === 'tr' ? tr : en);
  const price = (minor: number) => formatPrice(minor, lang);
  const name = (entry: { name: string; nameEn: string }) => localName(entry, lang);
  const products = useMemo(() => new Map(data.items.map((p) => [p.id, p])), [data.items]);
  const [cart, setCart] = useState<Cart>(emptyCart);
  // Async handlers read the latest persisted cart here, not the render they started in.
  const latest = useRef<Cart>(cart);
  const [panel, setPanel] = useState<Panel>(null);
  const [selected, setItem] = useState<Product>();
  // A refreshed menu replaces the products: an open product dialog follows it, so it never
  // offers choices or prices the menu no longer has.
  const item = selected && (products.get(selected.id) ?? { ...selected, available: false });
  const [editing, setEditing] = useState<number>();
  const [qty, setQty] = useState(1);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const [problem, setProblem] = useState<Problem>();
  // What the server last reported, per basket line (lineKey).
  const [flags, setFlags] = useState<ReadonlyMap<string, LineIssue>>(new Map());
  const [chosenPicks, setPicks] = useState<Picks>({});
  const picks = item ? prunePicks(item.optionGroups, chosenPicks) : chosenPicks;
  const [showMissing, setShowMissing] = useState(false);
  const [refused, setRefused] = useState<readonly string[]>([]);
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const [added, setAdded] = useState<Addition>();
  const [keepUndo, setKeepUndo] = useState(false);
  const [undone, setUndone] = useState(false);
  const paymentGroup = useRef<HTMLFieldSetElement>(null);
  const addedProduct = added && products.get(added.line.productId);
  const { totalMinor, count } = totals(cart.items);
  const pending = cart.pending;
  const frozen = !!pending || busy;
  const receipt = cart.receipt;
  const payment = chosenMethod(cart, data.policy.methods);
  const needsChoice = !payment && data.policy.methods.length > 1;
  const lines = cart.items;
  const quantities = new Map<string, number>();
  for (const line of lines)
    quantities.set(line.productId, (quantities.get(line.productId) ?? 0) + line.quantity);
  const states = lines.map((line) =>
    lineState(line, products.get(line.productId), flags.get(lineKey(line))),
  );
  const soldOut = states.some((state) => state.kind === 'unavailable');
  const reselect = states.some((state) => state.kind === 'selection');
  const changed = states.some((state) => state.kind === 'price');
  const selections = item ? toSelections(item.optionGroups, picks) : [];
  const missing = item ? missingGroups(item.optionGroups, picks) : [];
  const unitMinor = item ? unitPrice(item, selections) : 0;
  const unverified = !!problem && UNVERIFIED.has(problem);
  const demo = data.mode === 'DEMO';
  const { photoFor } = guestTheme(data.brand);
  const photo = item && photoFor(item.id);
  const point = pointLabel(data.point, lang);
  const issues: Record<Problem, string> = {
    shared: t(
      'Bu noktadan gönderilen bir siparişin yanıtı henüz alınmadı. Çift sipariş olmaması için aynı siparişi tekrar deneyin.',
      'An order sent from this spot is still unconfirmed. Retry that same order to avoid a duplicate.',
    ),
    review: t(
      'Bazı ürünlerin fiyatı veya durumu değişti. İşaretli satırları kontrol edin.',
      'Some items changed price or availability. Review the marked lines.',
    ),
    options: t(
      'Bazı seçenekler artık geçerli değil. İşaretli satırları düzenleyip yeniden seçin.',
      'Some options are no longer available. Edit the marked lines and choose again.',
    ),
    limit: t(
      'Sipariş tutarı üst sınırı aşıyor. Bazı ürünleri çıkarın.',
      'The order total is over the limit. Remove some items.',
    ),
    lost: t(
      'Oturum sona erdi ve önceki siparişinizin ulaşıp ulaşmadığı doğrulanamadı. Yeniden göndermeden önce personele sorun.',
      'Your session ended and we could not confirm whether your previous order arrived. Check with staff before sending it again.',
    ),
    released: t(
      'Sepetiniz taslak olarak duruyor. Önceki sipariş personele ulaştıysa yeniden göndermeyin.',
      'Your bag is kept as a draft. If staff already received the previous order, do not send it again.',
    ),
    offline: t('Bağlantınızı kontrol edip tekrar deneyin.', 'Check your connection and try again.'),
    retry: t(
      'Yanıt alınamadı. Aynı siparişi güvenle tekrar deneyin.',
      'No response yet. Retry the same order safely.',
    ),
    busy: t(
      'Şu anda çok yoğunuz. Birkaç saniye sonra tekrar deneyin.',
      'We are very busy right now. Try again in a few seconds.',
    ),
    session: t(
      'Oturum sona erdi. Yeni oturum için tekrar deneyin.',
      'Session expired. Try again to start a new session.',
    ),
    closed: t('Bu konum şu anda sipariş almıyor.', 'Orders are closed for this location.'),
    storage: t(
      'Güvenli sipariş için tarayıcıda site verilerine izin verin.',
      'Allow site storage in your browser to place an order safely.',
    ),
    recheck: t(
      'Menü veya ödeme koşulları değişti. Menüyü yenileyip sepetinizi kontrol edin.',
      'Menu or payment options changed. Refresh and review your bag.',
    ),
    invalid: t(
      'Sipariş bilgilerini ve tutarı kontrol edin.',
      'Check the order details and amount.',
    ),
    unknown: t(
      'Önceki siparişinizin ulaşıp ulaşmadığı doğrulanamadı. Yeniden göndermeden önce personele sorun.',
      'We could not confirm whether your previous order arrived. Check with staff before sending it again.',
    ),
  };

  useEffect(() => {
    const own = readCart(slot);
    const restored = adoptPending(own, readPending(slot));
    latest.current = restored;
    setCart(restored);
    if (restored !== own) saveCart(slot, restored);
    if (restored.pending) {
      setPanel('cart');
      setProblem(restored === own ? 'retry' : 'shared');
    }
  }, [slot]);
  const open = panel !== null;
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
    if (panel) {
      heading.current?.focus({ preventScroll: true });
      dialog.current?.querySelector('[data-scroll]')?.scrollTo(0, 0);
    }
  }, [panel]);

  useEffect(() => {
    if (!added || keepUndo) return;
    const timer = window.setTimeout(() => setAdded(undefined), 4500);
    return () => window.clearTimeout(timer);
  }, [added, keepUndo]);

  function clearFeedback() {
    setAdded(undefined);
    setKeepUndo(false);
    setUndone(false);
  }
  function persist(next: Cart) {
    latest.current = next;
    setCart(next);
    return saveCart(slot, next);
  }
  function close() {
    if (!lock.current) setPanel(null);
  }
  function openCart() {
    clearFeedback();
    setPanel(!lines.length && receipt ? 'receipt' : 'cart');
  }
  function select(p: Product, index?: number) {
    if (frozen || (index === undefined && lines.length >= 40)) {
      openCart();
      return;
    }
    const line = index === undefined ? undefined : lines[index];
    const state = index === undefined ? undefined : states[index];
    const reset = state?.kind === 'selection' ? state.groupIds : [];
    clearFeedback();
    setItem(p);
    setQty(line?.quantity ?? 1);
    setNote(line?.note ?? '');
    setPicks(picksFrom(p.optionGroups, line?.selections ?? [], reset));
    // "No longer available" only where the line had chosen something; a group that is new or
    // newly required is simply missing.
    setRefused(reset.filter((id) => line?.selections.some((entry) => entry.groupId === id)));
    setShowMissing(false);
    setEditing(index);
    setPanel('product');
  }
  function add(product: Product, quantity = 1, itemNote = '', chosen = selections) {
    if (frozen) {
      openCart();
      return;
    }
    const { cart: next, added: addition } = addLine(cart, product, quantity, itemNote, chosen);
    if (!addition) {
      // A full bag still takes more of an equal line; anything else shows the limit.
      if (lines.length >= 40) openCart();
      return;
    }
    persist(next);
    setUndone(false);
    setAdded(addition);
    close();
  }
  function quickAdd(product: Product) {
    // A required group is never skipped: the dialog opens on the options instead.
    if (requiresChoice(product)) select(product);
    else add(product, 1, '', []);
  }
  function undo() {
    if (!added || frozen) return;
    const next = undoAddition(cart, added);
    if (next !== cart) persist(next);
    clearFeedback();
    setUndone(true);
  }
  function saveItem() {
    if (!item?.available || frozen) return;
    if (missing.length) {
      setShowMissing(true);
      // Focus moves into the first group still missing; its error is part of its description.
      const group = missing[0]?.id;
      requestAnimationFrame(() =>
        dialog.current
          ?.querySelector<HTMLInputElement>(
            '[data-testid="group-' + group + '"] input:not(:disabled)',
          )
          ?.focus(),
      );
      return;
    }
    if (editing === undefined) {
      add(item, qty, note);
    } else {
      const edited = lines[editing];
      persist({
        ...cart,
        items: lines.map((line, i) =>
          i === editing ? sameLine(line, makeItem(item, qty, note, selections)) : line,
        ),
      });
      // The line was chosen and priced again against the (refreshed) menu: what the server said
      // about it is settled, and so is the banner about it.
      if (edited) setFlags(new Map([...flags].filter(([key]) => key !== lineKey(edited))));
      setProblem(undefined);
      setPanel('cart');
    }
  }
  function showPaymentOptions() {
    const group = paymentGroup.current;
    if (!group) return;
    group.querySelector('input')?.focus({ preventScroll: true });
    group.scrollIntoView({
      block: 'center',
      behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches
        ? 'instant'
        : 'smooth',
    });
  }
  function changeQuantity(index: number, quantity: number) {
    if (frozen || quantity > 20) return;
    const items =
      quantity === 0
        ? lines.filter((_, i) => i !== index)
        : lines.map((l, i) => (i === index ? sameLine(l, { ...l, quantity }) : l));
    persist({ ...cart, items, note: items.length ? cart.note : '' });
    setProblem(undefined);
  }
  async function submit() {
    if (lock.current || !payment || !lines.length || (!pending && (soldOut || reselect || changed)))
      return;
    let current = latest.current;
    if (!current.pending) {
      // Another tab may have sent an order from this point without an answer yet. Retry that
      // one instead of creating a second order.
      const adopted = adoptPending(current, readPending(slot));
      if (adopted !== current) {
        persist(adopted);
        setFlags(new Map());
        setProblem('shared');
        return;
      }
    }
    lock.current = true;
    setBusy(true);
    setProblem(undefined);
    const retrying = !!current.pending;
    let sent = false;
    try {
      let token = current.token;
      if (!token) {
        const guest = await openGuest(code);
        token = guest.token;
        current = { ...withoutToken(current), token };
        if (guest.expiresAt) current.tokenExpiresAt = guest.expiresAt;
        persist(current);
      }
      const attempt = attemptFor(current, payment, data.policy.version);
      const stored = {
        ...attempt,
        token,
        expiresAt: pendingExpiry(Date.now(), current.tokenExpiresAt),
      };
      if (!persist({ ...current, pending: attempt }) || !savePending(slot, stored)) {
        if (!retrying) {
          clearPending(slot, attempt.key);
          persist(current);
        }
        setProblem('storage');
        return;
      }
      sent = true;
      const confirmed = await sendOrder(code, token, attempt);
      clearPending(slot, attempt.key);
      const done: Cart = { ...emptyCart(), token, receipt: confirmed };
      if (current.tokenExpiresAt) done.tokenExpiresAt = current.tokenExpiresAt;
      persist(done);
      setFlags(new Map());
      setPanel('receipt');
    } catch (error) {
      const failure = classifyFailure(error, { retrying, sent });
      let next = latest.current;
      if (failure.dropPending) {
        clearPending(slot, next.pending?.key);
        next = withoutPending(next);
      }
      if (failure.dropToken) next = withoutToken(next);
      persist(next);
      if (failure.issues) {
        // The lines are still in the order they were sent, so the server's indexes apply. Only
        // refusals are kept; prices come from the menu fetched again below. A failure without
        // issues (429, 401, closed…) leaves earlier flags alone.
        const byLine = issuesByLine(next.items, failure.issues);
        setFlags(
          new Map(
            next.items.flatMap((line, i) => {
              const issue = byLine[i];
              return issue && issue.kind !== 'price' ? [[lineKey(line), issue] as const] : [];
            }),
          ),
        );
      }
      setProblem(failure.problem);
      // The menu loaded with the page is older than what the server just refused: the bag is
      // checked against a fresh one. If that fails, the guest reloads (the bag is kept).
      if (failure.issues && !(await refreshMenu())) setProblem('recheck');
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  function keepAsDraft() {
    if (lock.current) return;
    const current = latest.current;
    clearPending(slot, current.pending?.key);
    persist(releasePending(current, problem === 'lost'));
    setFlags(new Map());
    setProblem('released');
  }
  function acceptPrices() {
    persist({
      ...cart,
      items: lines.map((line, i) => {
        const state = states[i];
        return state?.kind === 'price'
          ? sameLine(line, { ...line, expectedUnitMinor: state.currentUnitMinor })
          : line;
      }),
    });
  }

  function stepper(value: number, update: (v: number) => void, label: string, canRemove = false) {
    const remove = canRemove && value === 1;
    return (
      <div className={s.stepper} role="group" aria-label={label}>
        <button
          type="button"
          aria-label={remove ? t('Sepetten kaldır', 'Remove item') : t('Azalt', 'Decrease')}
          onClick={() => update(value - 1)}
          disabled={frozen || (!canRemove && value === 1)}
        >
          {remove ? <Trash2 size={16} /> : <Minus size={16} />}
        </button>
        <span aria-live="polite">{value}</span>
        <button
          type="button"
          aria-label={t('Artır', 'Increase')}
          disabled={frozen || value === 20}
          onClick={() => update(value + 1)}
        >
          <Plus size={16} />
        </button>
      </div>
    );
  }
  function noteField(isItem: boolean) {
    const value = isItem ? note : cart.note;
    // The point does not take notes; a note already in the bag is still sent and refused clearly.
    if (!data.notes && !value) return null;
    return (
      <label className={s.note}>
        <span>
          {isItem ? t('Ürün notu', 'Item note') : t('Sipariş notu', 'Order note')}{' '}
          <small>{t('İsteğe bağlı', 'Optional')}</small>
        </span>
        <textarea
          data-testid={isItem ? 'item-note' : 'order-note'}
          maxLength={300}
          rows={2}
          value={value}
          disabled={frozen}
          placeholder={
            isItem
              ? t('Örn. Daha az şekerli olsun.', 'E.g. Less sugar, please.')
              : t('Örn. Hepsi birlikte gelsin.', 'E.g. Please serve everything together.')
          }
          onChange={(e) =>
            isItem ? setNote(e.target.value) : persist({ ...cart, note: e.target.value })
          }
        />
        {value.length > 240 && <small>{value.length}/300</small>}
      </label>
    );
  }
  const title =
    panel === 'product' && item
      ? name(item)
      : panel === 'receipt'
        ? lines.length
          ? t('Son siparişim', 'Last order')
          : t('Sipariş kaydedildi', 'Order recorded')
        : t('Sepetim', 'My bag');
  return (
    <>
      {children({
        onSelect: (p) => select(p),
        onQuickAdd: quickAdd,
        quantities,
        onCart: openCart,
        count,
        totalMinor,
      })}
      <span className={s.sr} role="status">
        {added && addedProduct
          ? t(
              added.quantity + ' × ' + name(addedProduct) + ' sepete eklendi.',
              added.quantity + ' × ' + name(addedProduct) + ' added to bag.',
            )
          : undone
            ? t('Ekleme geri alındı.', 'Addition undone.')
            : ''}
      </span>
      {added && addedProduct && !panel && (
        <div
          className={s.toast}
          data-testid="added-item"
          lang={lang}
          onMouseEnter={() => setKeepUndo(true)}
          onMouseLeave={(e) => {
            if (!e.currentTarget.contains(document.activeElement)) setKeepUndo(false);
          }}
          onFocus={() => setKeepUndo(true)}
          onBlur={() => setKeepUndo(false)}
        >
          <span className={s.tick}>
            <Check size={15} aria-hidden="true" />
          </span>
          <span className={s.addedName}>
            <strong>
              {added.quantity}&nbsp;×&nbsp;{name(addedProduct)}
            </strong>
            <small>{t('Sepete eklendi', 'Added to bag')}</small>
          </span>
          <button type="button" data-testid="undo-add" onClick={undo}>
            <Undo2 size={16} />
            {t('Geri al', 'Undo')}
          </button>
        </div>
      )}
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
        {panel && (
          <div className={s.sheet} lang={lang}>
            <div className={s.top}>
              {panel === 'cart' && (
                <h2 id="shopping-title" tabIndex={-1} ref={heading}>
                  {title}
                </h2>
              )}
              {panel === 'product' && editing !== undefined ? (
                <button className={s.back} onClick={openCart}>
                  <ArrowLeft size={17} />
                  {t('Sepet', 'Bag')}
                </button>
              ) : (
                <span>
                  <MapPin size={15} />
                  {point}
                </span>
              )}
              <button
                type="button"
                data-testid="close-sheet"
                aria-label={t('Kapat', 'Close')}
                disabled={busy}
                onClick={close}
              >
                <X size={20} />
              </button>
            </div>
            <div className={s.scroll} data-scroll="">
              {panel === 'product' && item && photo && (
                <img className={s.hero} src={photo} alt="" />
              )}
              {panel === 'receipt' && (
                <CircleCheck className={s.check} size={42} strokeWidth={1.5} />
              )}
              {panel !== 'cart' && (
                <h2 id="shopping-title" tabIndex={-1} ref={heading}>
                  {title}
                </h2>
              )}
              {panel === 'product' && item && (
                <>
                  <div className={s.meta}>{price(item.priceMinor)}</div>
                  {item.optionGroups.length > 0 && (
                    <p className={s.unitPrice} aria-live="polite" data-testid="item-price">
                      {t('Seçimlerinizle birim fiyat: ', 'Unit price with your choices: ') +
                        price(unitMinor)}
                    </p>
                  )}
                  {item.optionGroups.length > 0 && (
                    <OptionPicker
                      groups={item.optionGroups}
                      picks={picks}
                      onChange={(next) => setPicks(next)}
                      lang={lang}
                      disabled={frozen || !item.available}
                      refused={refused}
                      showMissing={showMissing}
                    />
                  )}
                  {noteField(true)}
                  {!item.available && (
                    <p className={s.warning}>{t('Şu anda tükendi.', 'Sold out.')}</p>
                  )}
                </>
              )}
              {panel === 'cart' && receipt && (
                <button
                  type="button"
                  className={s.lastReceipt}
                  data-testid="last-receipt"
                  disabled={busy}
                  onClick={() => setPanel('receipt')}
                >
                  <ReceiptText size={17} />
                  {t('Son siparişim', 'Last order')}
                  <span>#{receipt.id.slice(0, 8).toUpperCase()}</span>
                  <ChevronRight size={17} />
                </button>
              )}
              {panel === 'cart' &&
                (!lines.length ? (
                  <div className={s.empty}>
                    <ShoppingBag size={34} />
                    <p>{t('Sepetiniz henüz boş.', 'Your bag is empty.')}</p>
                  </div>
                ) : (
                  <>
                    {lines.map((line, i) => {
                      const p = products.get(line.productId);
                      const label = p ? name(p) : line.productId;
                      const img = p && photoFor(p.id);
                      const state = states[i] ?? { kind: 'ok' };
                      const chosen = chosenLabels(p, line.selections, name);
                      return (
                        <div
                          key={lineKey(line)}
                          className={s.line}
                          data-testid={'line-' + line.productId}
                          data-issue={pending || state.kind === 'ok' ? undefined : state.kind}
                        >
                          {img ? (
                            <img className={s.thumb} src={img} alt="" />
                          ) : (
                            <span className={s.thumb}>
                              <Coffee size={21} />
                            </span>
                          )}
                          <div className={s.body}>
                            <div className={s.spread}>
                              <strong>{label}</strong>
                              <b>{price(line.expectedUnitMinor * line.quantity)}</b>
                            </div>
                            {chosen.length > 0 && (
                              <ul
                                className={s.chosen}
                                aria-label={t('Seçenekler', 'Options')}
                                data-testid="chosen-options"
                              >
                                {chosen.map((option) => (
                                  <li key={option.groupId + ':' + option.choiceId}>
                                    {option.group}: {option.choice}
                                    {option.deltaMinor > 0 &&
                                      ' (+' + price(option.deltaMinor) + ')'}
                                  </li>
                                ))}
                              </ul>
                            )}
                            {line.note && <div className={s.lineNote}>{line.note}</div>}
                            {!pending &&
                              (state.kind === 'unavailable' ? (
                                <span className={s.warning}>
                                  {t('Tükendi. Sepetten kaldırın.', 'Sold out. Remove this item.')}
                                </span>
                              ) : state.kind === 'selection' ? (
                                <span className={s.warning}>
                                  {t(
                                    'Seçenekler artık geçerli değil. Düzenleyip yeniden seçin.',
                                    'These options are no longer available. Edit to choose again.',
                                  )}
                                </span>
                              ) : state.kind === 'price' ? (
                                <span className={s.warning}>
                                  {t('Yeni birim fiyatı ', 'New unit price ') +
                                    price(state.currentUnitMinor)}
                                </span>
                              ) : null)}
                            <div className={s.spread}>
                              {p && (
                                <button
                                  className={s.edit}
                                  disabled={frozen || state.kind === 'unavailable'}
                                  onClick={() => select(p, i)}
                                  data-testid="edit-line"
                                >
                                  <Pencil size={14} />
                                  {t('Düzenle', 'Edit')}
                                </button>
                              )}
                              {stepper(line.quantity, (q) => changeQuantity(i, q), label, true)}
                            </div>
                          </div>
                        </div>
                      );
                    })}
                    {lines.length >= 40 && (
                      <p>
                        {t(
                          'Bir siparişte en fazla 40 satır olabilir.',
                          'Up to 40 lines per order.',
                        )}
                      </p>
                    )}
                    {noteField(false)}
                    <fieldset ref={paymentGroup} className={s.payments} disabled={frozen}>
                      <legend>{t('Ödeme yöntemi', 'Payment method')}</legend>
                      {(pending ? [pending.body.payment] : data.policy.methods).map((m) => {
                        const Icon = methods[m].icon;
                        return (
                          <label key={m} data-testid={'payment-' + m}>
                            <input
                              type="radio"
                              name="payment"
                              checked={payment === m}
                              onChange={() => persist({ ...cart, method: m })}
                            />
                            <Icon size={19} />
                            {methods[m][lang]}
                            <span>{payment === m && <Check size={13} />}</span>
                          </label>
                        );
                      })}
                      {!payment && !needsChoice && (
                        <p role="alert">
                          {t('Bu konumda siparişler kapalı.', 'Ordering is unavailable here.')}
                        </p>
                      )}
                    </fieldset>
                  </>
                ))}
              {panel === 'receipt' && receipt && (
                <section data-testid="receipt" className={s.receipt}>
                  <div className={s.meta}>
                    <span>#{receipt.id.slice(0, 8).toUpperCase()}</span>{' '}
                    {methods[receipt.method]?.[lang]}
                  </div>
                  <p className={s.state}>
                    {receipt.state === 'AWAITING_PAYMENT'
                      ? t('Ödeme bekleniyor', 'Awaiting payment')
                      : receipt.state === 'AWAITING_ROOM_APPROVAL'
                        ? t('Resepsiyon onayı bekleniyor', 'Awaiting reception approval')
                        : t('Personel onayı bekleniyor', 'Awaiting staff approval')}
                  </p>
                  {receipt.items.map((line, i) => (
                    <div key={i + ':' + line.productId} className={s.summary}>
                      <div className={s.spread}>
                        <strong>
                          {line.quantity}&nbsp;×&nbsp;
                          {localName(
                            { name: line.name, nameEn: products.get(line.productId)?.nameEn },
                            lang,
                          )}
                        </strong>
                        <b>{price(line.quantity * line.unitMinor)}</b>
                      </div>
                      {Array.isArray(line.selections) && line.selections.length > 0 && (
                        <ul className={s.chosen} aria-label={t('Seçenekler', 'Options')}>
                          {line.selections.map((option, j) => (
                            <li key={j}>
                              {option.groupName}: {option.choiceName}
                              {option.priceDeltaMinor > 0 &&
                                ' (+' + price(option.priceDeltaMinor) + ')'}
                            </li>
                          ))}
                        </ul>
                      )}
                      {line.note && <div className={s.lineNote}>{line.note}</div>}
                    </div>
                  ))}
                  {receipt.note && <p className={s.lineNote}>{receipt.note}</p>}
                  <div className={s.spread}>
                    <strong>{t('Toplam', 'Total')}</strong>
                    <b>{price(receipt.totalMinor)}</b>
                  </div>
                  {demo && (
                    <p className={s.disclaimer}>
                      {t(
                        'Demo kaydıdır. Tahsilat yapılmadı, oda hesabına ücret yazılmadı.',
                        'Demo only. No payment or room charge was made.',
                      )}
                    </p>
                  )}
                </section>
              )}
            </div>
            <div className={s.footer}>
              {panel === 'product' && item ? (
                <>
                  {item.available && missing.length > 0 && (
                    <p
                      className={s.missing}
                      id="missing-options"
                      role="status"
                      data-testid="missing-options"
                    >
                      {(showMissing
                        ? t('Sepete eklemeden önce seçin: ', 'Choose before adding: ')
                        : t('Seçim gerekli: ', 'Choose: ')) +
                        missing.map((group) => name(group)).join(', ')}
                    </p>
                  )}
                  <div className={s.actions}>
                    {stepper(qty, setQty, t('Adet', 'Quantity'))}
                    <button
                      className={s.primary}
                      data-testid="add-item"
                      disabled={!item.available || frozen}
                      // Stays focusable while options are missing, so pressing it says what is.
                      aria-disabled={(item.available && missing.length > 0) || undefined}
                      aria-describedby={
                        item.available && missing.length ? 'missing-options' : undefined
                      }
                      onClick={saveItem}
                    >
                      {editing !== undefined
                        ? t('Güncelle', 'Update')
                        : t('Sepete ekle', 'Add to bag')}
                      <b>{price(unitMinor * qty)}</b>
                    </button>
                  </div>
                </>
              ) : panel === 'cart' && lines.length > 0 ? (
                <>
                  {demo && (
                    <p className={s.demoNotice}>
                      {t(
                        'Demo siparişi. Ödeme alınmaz ve sipariş mutfağa gönderilmez.',
                        'Demo only. No payment will be taken or order sent to the kitchen.',
                      )}
                    </p>
                  )}
                  {problem && (
                    <p className={s.warning} role="alert" data-testid="order-problem">
                      {issues[problem]}
                    </p>
                  )}
                  {unverified ? (
                    <button
                      type="button"
                      className={s.primary}
                      data-testid="keep-draft"
                      disabled={busy}
                      onClick={keepAsDraft}
                    >
                      {t('Sepeti taslak olarak tut', 'Keep bag as draft')}
                    </button>
                  ) : problem === 'recheck' ? (
                    <button className={s.primary} onClick={() => location.reload()}>
                      {t('Menüyü yenile', 'Refresh menu')}
                    </button>
                  ) : changed && !soldOut && !reselect && !pending ? (
                    <button
                      className={s.primary}
                      data-testid="accept-prices"
                      onClick={acceptPrices}
                    >
                      {t('Yeni fiyatları kabul et', 'Accept new prices')}
                    </button>
                  ) : (
                    <button
                      type="button"
                      className={s.primary}
                      data-testid="submit-order"
                      disabled={
                        busy || (!payment && !needsChoice) || (!pending && (soldOut || reselect))
                      }
                      onClick={needsChoice ? showPaymentOptions : submit}
                    >
                      {busy
                        ? t('Gönderiliyor…', 'Submitting…')
                        : pending
                          ? t('Tekrar dene', 'Retry')
                          : needsChoice
                            ? t('Ödeme yöntemi seç', 'Choose payment')
                            : problem === 'released'
                              ? t('Yeni sipariş olarak gönder', 'Send as a new order')
                              : t('Sipariş ver', 'Place order')}
                      <b>{price(totalMinor)}</b>
                    </button>
                  )}
                </>
              ) : (
                <button
                  className={s.primary}
                  data-testid={
                    panel === 'receipt' && lines.length ? 'back-to-cart' : 'back-to-menu'
                  }
                  onClick={panel === 'receipt' && lines.length ? openCart : close}
                >
                  {panel === 'receipt' && lines.length
                    ? t('Sepetime dön', 'Back to bag')
                    : t('Menüye dön', 'Back to menu')}
                  <ChevronRight size={17} />
                </button>
              )}
            </div>
          </div>
        )}
      </dialog>
    </>
  );
}
