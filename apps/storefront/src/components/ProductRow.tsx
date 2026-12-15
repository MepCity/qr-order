'use client';
import { useEffect, useId, useRef } from 'react';
import styles from '@qr/guest-theme/ProductRow.module.css';
import type { I18n } from '../i18n';
import { upperName } from '../i18n/uppercase';
import type { Product } from '../types';
import { requiresChoice } from './options';

export interface ProductRowProps {
  product: Product;
  photo: string | undefined;
  quantity: number;
  /** Whether the bag holds a plain line of this product, i.e. "−" can decrement it directly. */
  hasPlainLine: boolean;
  latinWords?: readonly string[] | undefined;
  i18n: I18n;
  onSelect: (product: Product) => void;
  onQuickAdd: (product: Product) => void;
  onQuickRemove: (product: Product) => void;
}

export default function ProductRow({
  product,
  photo,
  quantity,
  hasPlainLine,
  latinWords,
  i18n,
  onSelect,
  onQuickAdd,
  onQuickRemove,
}: ProductRowProps) {
  const uid = useId();
  const { t, money: price } = i18n;
  const needsOptions = requiresChoice(product);
  const filled = !needsOptions && quantity > 0;
  const displayName = upperName(product.name, i18n.locale, latinWords);
  // Without a plain line, "−" only opens the bag, where the customised lines are edited.
  const removeLabel = t(hasPlainLine ? 'product.quickRemove' : 'product.editInBag', {
    name: product.name,
  });
  const soldId = uid + '-sold';
  const inBagId = uid + '-bag';
  const qtyId = uid + '-qty';

  const addBtnRef = useRef<HTMLButtonElement>(null);
  const collapseFocus = useRef(false);
  const wasFilled = useRef(filled);

  useEffect(() => {
    if (wasFilled.current && !filled && collapseFocus.current) {
      addBtnRef.current?.focus();
    }
    wasFilled.current = filled;
    collapseFocus.current = false;
  }, [filled]);

  return (
    <article className={styles.row}>
      <button
        type="button"
        data-testid={'product-' + product.id}
        className={styles.rowButton}
        onClick={() => onSelect(product)}
        // Sold-out items stay focusable so their details can be read; ordering is disabled inside.
        data-unavailable={product.available ? undefined : ''}
        aria-describedby={product.available ? undefined : soldId}
        aria-haspopup="dialog"
        aria-label={t('product.details', { name: product.name })}
      >
        {photo && (
          <span className={styles.photo}>
            <img src={photo} width={146} height={146} loading="lazy" alt="" draggable={false} />
          </span>
        )}
        <span className={photo ? styles.info : `${styles.info} ${styles.infoNoPhoto}`}>
          <b className={styles.productName} lang={i18n.locale}>
            {displayName}
          </b>
          <span className={styles.priceLine}>
            <span className={styles.price}>{price(product.priceMinor)}</span>
            {needsOptions && quantity > 0 && (
              <em
                id={inBagId}
                className={styles.inBag}
                lang={i18n.ui}
                data-testid={'in-bag-' + product.id}
              >
                {t('product.inBagShort', { count: quantity })}
              </em>
            )}
          </span>
        </span>
      </button>
      {product.available ? (
        needsOptions ? (
          <div className={styles.control}>
            <button
              type="button"
              data-testid={'quick-add-' + product.id}
              aria-label={t('product.quickAdd', { name: product.name })}
              aria-haspopup="dialog"
              aria-describedby={quantity > 0 ? inBagId : undefined}
              onClick={() => onQuickAdd(product)}
              className={styles.ctrlBtn}
            >
              <span aria-hidden="true">+</span>
            </button>
          </div>
        ) : (
          <div
            className={filled ? `${styles.control} ${styles.controlFilled}` : styles.control}
            data-testid={'row-control-' + product.id}
          >
            {filled && (
              <button
                type="button"
                data-testid={'quick-remove-' + product.id}
                aria-label={removeLabel}
                title={hasPlainLine ? undefined : removeLabel}
                onClick={() => {
                  if (quantity === 1) collapseFocus.current = true;
                  onQuickRemove(product);
                }}
                onBlur={() => {
                  collapseFocus.current = false;
                }}
                className={styles.ctrlBtn}
              >
                <span aria-hidden="true">−</span>
              </button>
            )}
            <output
              id={qtyId}
              className={`${styles.ctrlQty} ${
                filled ? (quantity % 2 === 0 ? styles.qtyHopA : styles.qtyHopB) : ''
              }`}
              data-testid={'qty-' + product.id}
              aria-live="polite"
              aria-label={filled ? t('product.inBag', { count: quantity }) : undefined}
            >
              {filled ? i18n.number(quantity) : ''}
            </output>
            <button
              ref={addBtnRef}
              type="button"
              data-testid={'quick-add-' + product.id}
              aria-label={t('product.quickAdd', { name: product.name })}
              data-active={quantity || undefined}
              aria-describedby={filled ? qtyId : undefined}
              onClick={() => onQuickAdd(product)}
              className={styles.ctrlBtn}
            >
              <span aria-hidden="true">+</span>
            </button>
          </div>
        )
      ) : (
        <span id={soldId} className={styles.sold}>
          {t('product.closed')}
        </span>
      )}
    </article>
  );
}
