'use client';
import type { RefObject } from 'react';
import { ChevronRight, CircleCheck, MapPin } from 'lucide-react';
import type { I18n } from '../i18n';
import type { MenuData, Product } from '../types';
import type { Receipt } from './cart';
import { receiptLabels } from './receiptLabels';
import { CloseSheetButton, OptionLine } from './ShoppingParts';
import s from '@qr/guest-theme/Shopping.module.css';

export interface ReceiptPanelProps {
  receipt: Receipt;
  data: Pick<MenuData, 'point' | 'mode' | 'locale' | 'defaultLocale'>;
  products: ReadonlyMap<string, Product>;
  hasLines: boolean;
  busy: boolean;
  i18n: I18n;
  headingRef: RefObject<HTMLHeadingElement | null>;
  onClose: () => void;
  onBackToCart: () => void;
}

export default function ReceiptPanel({
  receipt,
  data,
  products,
  hasLines,
  busy,
  i18n,
  headingRef,
  onClose,
  onBackToCart,
}: ReceiptPanelProps) {
  const { t, money: price } = i18n;
  return (
    <>
      <div className={s.top}>
        <span lang={i18n.locale}>
          <MapPin size={15} />
          {data.point}
        </span>
        <CloseSheetButton busy={busy} i18n={i18n} onClose={onClose} />
      </div>
      <div className={s.scroll} data-scroll="">
        <CircleCheck className={s.check} size={42} strokeWidth={1.5} />
        <h2 id="shopping-title" tabIndex={-1} ref={headingRef}>
          {hasLines ? t('receipt.last') : t('receipt.recorded')}
        </h2>
        <section data-testid="receipt" className={s.receipt}>
          <div className={s.meta}>
            <span>#{receipt.id.slice(0, 8).toUpperCase()}</span> {t(`payment.${receipt.method}`)}
          </div>
          <p className={s.state}>{t(`receipt.${receipt.state}`)}</p>
          {receipt.items.map((line, i) => {
            const labels = receiptLabels(line, products.get(line.productId), data);
            return (
              <div key={i + ':' + line.productId} className={s.summary}>
                <div className={s.spread}>
                  <strong>
                    {i18n.number(line.quantity)}&nbsp;×&nbsp;
                    <span lang={labels.name.lang}>{labels.name.text}</span>
                  </strong>
                  <b>{price(line.quantity * line.unitMinor, receipt.currency)}</b>
                </div>
                {labels.options.length > 0 && (
                  <ul className={s.chosen} aria-label={t('bag.options')}>
                    {labels.options.map((option) => (
                      <li key={option.key}>
                        <OptionLine
                          group={option.group}
                          choice={option.choice}
                          deltaMinor={option.deltaMinor}
                          currency={receipt.currency}
                          i18n={i18n}
                        />
                      </li>
                    ))}
                  </ul>
                )}
                {line.note && <div className={s.lineNote}>{line.note}</div>}
              </div>
            );
          })}
          {receipt.note && <p className={s.lineNote}>{receipt.note}</p>}
          <div className={s.spread}>
            <strong>{t('receipt.total')}</strong>
            <b>{price(receipt.totalMinor, receipt.currency)}</b>
          </div>
          {data.mode === 'DEMO' && <p className={s.disclaimer}>{t('receipt.demo')}</p>}
        </section>
      </div>
      <div className={s.footer}>
        <button
          className={s.primary}
          data-testid={hasLines ? 'back-to-cart' : 'back-to-menu'}
          onClick={hasLines ? onBackToCart : onClose}
        >
          {hasLines ? t('bag.backToBag') : t('bag.backToMenu')}
          <ChevronRight size={17} />
        </button>
      </div>
    </>
  );
}
