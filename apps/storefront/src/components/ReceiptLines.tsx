'use client';

import type { I18n } from '../i18n';
import type { MenuData, Product } from '../types';
import type { Receipt } from './cart';
import type { GuestRoundDto } from './guestApi';
import { receiptLabels } from './receiptLabels';
import { OptionLine } from './ShoppingParts';
import o from '@qr/guest-theme/Orders.module.css';
import cs from '@qr/guest-theme/CartSheet.module.css';
import s from '@qr/guest-theme/Shopping.module.css';

/** The lines of a receipt, struck through where staff voided them since. */
export function ReceiptLines({
  receipt,
  liveRound,
  data,
  products,
  i18n,
}: {
  readonly receipt: Receipt;
  readonly liveRound: GuestRoundDto | undefined;
  readonly data: Pick<MenuData, 'point' | 'mode' | 'locale' | 'defaultLocale'>;
  readonly products: ReadonlyMap<string, Product>;
  readonly i18n: I18n;
}) {
  const { t, money: price } = i18n;
  return (
    <>
      {receipt.items.map((line, i) => {
        const labels = receiptLabels(line, products.get(line.productId), data);
        const voided = liveRound?.lines[i]?.voided === true;
        return (
          <div key={i + ':' + line.productId} className={cs.summary}>
            <div className={s.spread}>
              <strong className={voided ? o.voidedLine : undefined}>
                {i18n.number(line.quantity)}&nbsp;×&nbsp;
                <span lang={labels.name.lang}>{labels.name.text}</span>
                {voided ? ` (${t('orders.voidedLine')})` : ''}
              </strong>
              <b className={voided ? o.voidedLine : undefined}>
                {price(line.quantity * line.unitMinor, receipt.currency)}
              </b>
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
    </>
  );
}
