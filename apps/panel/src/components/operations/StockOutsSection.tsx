'use client';

import { localize } from '@qr/domain';
import { useEffect, useState, type FormEvent } from 'react';
import { useI18n } from '../../i18n/context';
import { useActionLock } from '../../lib/action-lock';
import { apiRequest } from '../../lib/client';
import type { StockOutDto } from '../../lib/ops-types';
import { fetchAllPages } from '../../lib/pagination';
import type { ProductDto } from '../../lib/types';
import { ErrorBanner, TruncatedNotice } from '../Feedback';
import ui from '../ui.module.css';
import styles from './Operations.module.css';

export function StockOutsSection({
  branchId,
  defaultLocale,
  stockOuts,
  canManage,
  onChanged,
}: {
  readonly branchId: string;
  readonly defaultLocale: string;
  readonly stockOuts: readonly StockOutDto[];
  readonly canManage: boolean;
  readonly onChanged: () => Promise<void>;
}) {
  const { i18n } = useI18n();
  const [products, setProducts] = useState<ProductDto[]>([]);
  const [truncated, setTruncated] = useState(false);
  const [productId, setProductId] = useState('');
  const [untilLocal, setUntilLocal] = useState('');
  const lock = useActionLock();
  const busyKey = lock.busyId;
  const [error, setError] = useState<unknown>(undefined);

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const res = await fetchAllPages<ProductDto>('/products', { archived: 'exclude' });
        if (!active) return;
        setProducts(res.items);
        setTruncated(res.truncated);
        setProductId((prev) => prev || res.items[0]?.id || '');
      } catch (err) {
        if (active) setError(err);
      }
    })();
    return () => {
      active = false;
    };
  }, [branchId]);

  const productName = (id: string) => {
    const found = products.find((p) => p.id === id);
    return found ? localize(found.name, i18n.ui, defaultLocale) : id;
  };

  const handleMarkOut = async (e: FormEvent) => {
    e.preventDefault();
    if (!canManage || !productId) return;
    await lock.run('add', async () => {
      setError(undefined);
      try {
        const until = untilLocal ? new Date(untilLocal).toISOString() : null;
        await apiRequest(`/branches/${branchId}/stock-outs/${productId}`, {
          method: 'PUT',
          body: { until },
        });
        setUntilLocal('');
        await onChanged();
      } catch (err) {
        setError(err);
      }
    });
  };

  const handleClear = async (id: string) => {
    if (!canManage) return;
    await lock.run(id, async () => {
      setError(undefined);
      try {
        await apiRequest(`/branches/${branchId}/stock-outs/${id}`, { method: 'DELETE' });
        await onChanged();
      } catch (err) {
        setError(err);
      }
    });
  };

  return (
    <section className={`${ui.card} ${ui.stack}`} data-testid="stock-outs-section">
      <h2 className={ui.sectionTitle}>{i18n.t('ops.stock.title')}</h2>
      <ErrorBanner error={error} />
      <TruncatedNotice truncated={truncated} />
      {canManage && products.length > 0 && (
        <form onSubmit={(e) => void handleMarkOut(e)} className={ui.row}>
          <div className={ui.field}>
            <label htmlFor="stockout-product">{i18n.t('ops.stock.product')}</label>
            <select
              id="stockout-product"
              className={ui.select}
              value={productId}
              disabled={busyKey !== null}
              onChange={(e) => setProductId(e.target.value)}
              data-testid="stockout-product-select"
            >
              {products.map((p) => (
                <option key={p.id} value={p.id}>
                  {localize(p.name, i18n.ui, defaultLocale)} ({p.id})
                </option>
              ))}
            </select>
          </div>
          <div className={ui.field}>
            <label htmlFor="stockout-until">{i18n.t('ops.stock.until')}</label>
            <input
              id="stockout-until"
              type="datetime-local"
              className={ui.input}
              value={untilLocal}
              disabled={busyKey !== null}
              onChange={(e) => setUntilLocal(e.target.value)}
              data-testid="stockout-until-input"
            />
          </div>
          <button
            type="submit"
            className={`${ui.button} ${styles.touchBtn} ${ui.danger}`}
            disabled={busyKey !== null || !productId}
            data-testid="stockout-submit-btn"
          >
            {i18n.t('ops.stock.markOut')}
          </button>
        </form>
      )}
      {stockOuts.length === 0 ? (
        <p className={ui.muted}>{i18n.t('ops.stock.empty')}</p>
      ) : (
        <ul className={styles.itemList}>
          {stockOuts.map((stop) => (
            <li
              key={stop.productId}
              className={styles.itemTop}
              data-testid={`stockout-row-${stop.productId}`}
            >
              <div>
                <strong>{productName(stop.productId)}</strong>{' '}
                <span className={ui.muted}>
                  {stop.until
                    ? i18n.t('ops.stock.untilLabel', { time: i18n.dateTime(stop.until) })
                    : i18n.t('ops.stock.indefinite')}
                </span>
              </div>
              {canManage && (
                <button
                  type="button"
                  className={`${ui.button} ${styles.touchBtn}`}
                  disabled={busyKey === stop.productId}
                  onClick={() => void handleClear(stop.productId)}
                  data-testid={`stockout-clear-${stop.productId}`}
                >
                  {i18n.t('ops.stock.clear')}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
